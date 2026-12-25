import type { ApprovalDecision, Item } from "@harness/protocol";
import { useEffect, useRef, useState } from "react";
import type { HarnessStore } from "./connection.js";
import { Icon, type IconName } from "./icons.js";
import type { ApprovalRequest, QuestionRequest } from "./state.js";
import { plainAddress, siteCard } from "./steps.js";
import { Menu, overlayOpen } from "./ui.js";

/** О чём спрашивает агент: заголовок и кнопка по виду действия. */
const KINDS: Record<ApprovalRequest["action"]["kind"], { icon: IconName; title: string; ok: string }> = {
  command: { icon: "term", title: "Агент просит разрешение на запуск команды", ok: "Да, запустить" },
  fileWrite: { icon: "doc", title: "Агент просит разрешение на изменение файла", ok: "Да, изменить" },
  network: { icon: "globe", title: "Агент просит разрешение открыть адрес", ok: "Да, открыть" },
  memory: { icon: "book", title: "Агент просит разрешение на запись в память", ok: "Да, записать" },
  site: { icon: "globe", title: "Агент просит разрешение на действие на сайте", ok: "Да, разрешить" },
  tool: { icon: "ask", title: "Агент просит разрешение на действие", ok: "Да, разрешить" },
};

/** Только что появившееся окно не принимает Enter: им могли заканчивать своё сообщение. */
const GUARD_MS = 700;

/** Запрос разрешения: стоит над полем ввода, пока на него не ответят. */
export function ApprovalPanel({
  request,
  more,
  folder,
  canUndo,
  onShowPage,
  store,
}: {
  request: ApprovalRequest;
  /** Сколько ещё запросов ждёт за этим. */
  more: number;
  folder: string;
  /** Есть снимок папки до хода: изменения можно откатить. */
  canUndo: boolean;
  /** Показать страницу, о которой вопрос (P5-06). */
  onShowPage?: (() => void) | undefined;
  store: HarnessStore;
}) {
  const { action } = request;
  const kind = { ...KINDS[action.kind], ...(action.kind === "site" ? siteCard(action) : {}) };
  const shown = useRef(0);
  const answer = (d: ApprovalDecision) => store.answerApproval(request.threadId, request.requestId, d);
  const answerRef = useRef(answer);
  answerRef.current = answer;
  // biome-ignore lint/correctness/useExhaustiveDependencies: отсчёт заново для каждого запроса
  useEffect(() => {
    shown.current = Date.now();
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "Enter" && e.key !== "Escape") || e.repeat || e.isComposing) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || overlayOpen()) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      // клавиши принадлежат терминалу, другому полю или кнопке, а также начатому сообщению
      if (t?.closest(".terminal, input, [contenteditable]")) return;
      if (e.key === "Enter" && t?.closest("button, summary, a")) return;
      if (t instanceof HTMLTextAreaElement && t.value.trim()) return;
      if (Date.now() - shown.current < GUARD_MS) return;
      e.preventDefault();
      e.stopPropagation();
      answerRef.current(e.key === "Enter" ? "accept" : "decline");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [request.requestId]);
  const planMode = action.summary.includes("режим «план»");
  const where = action.note
    ? action.note
    : action.kind === "command"
      ? planMode
        ? "Сейчас режим «План»: любая команда — только с твоего согласия."
        : `В папке «${folder}», без интернета.${canUndo ? " Изменения можно откатить." : ""}`
      : action.kind === "site"
        ? "Отправку, покупку, удаление и скачивание подтверждаешь каждый раз."
        : `В папке «${folder}».${canUndo && action.kind === "fileWrite" ? " Изменения можно откатить." : ""}`;
  // у адреса правило — на весь сайт: `web:site.kz`
  const site = action.kind === "network" ? action.rule?.replace(/^web:/, "") : undefined;
  const always = [
    ...(action.rule
      ? [
          {
            key: "always",
            label: site ? `Весь ${site} всегда в этой папке` : "Всегда в этой папке",
            hint: `запомню правило «${action.rule}»`,
            onSelect: () => answer("acceptAlways"),
          },
        ]
      : []),
    // у действий на сайте и простое «да» — до конца чата
    ...(action.chat
      ? []
      : [
          {
            key: "session",
            label: site ? `Весь ${site} в этом треде` : "Только в этом треде",
            hint: "до перезапуска агента",
            onSelect: () => answer("acceptForSession"),
          },
        ]),
  ];
  return (
    <section className="ask approval" aria-label={kind.title}>
      <header>
        <span className="ask-tile">
          <Icon name={kind.icon} size={19} />
        </span>
        <div>
          <h2>{kind.title}</h2>
          <p>
            {where}
            {more ? ` Следом ещё запросов: ${more}.` : ""}
          </p>
        </div>
        {action.kind === "site" && onShowPage ? (
          <button type="button" className="text-btn strong ask-page" onClick={onShowPage}>
            <Icon name="eye" size={15} /> Показать страницу
          </button>
        ) : null}
      </header>
      <pre className="ask-code">
        {site ? plainAddress(action.detail ?? "") : action.detail || action.summary}
      </pre>
      <div className="ask-actions">
        <button type="button" className="btn btn-ask" onClick={() => answer("accept")}>
          {kind.ok} <kbd>Enter</kbd>
        </button>
        {action.once ? null : (
          <Menu className="btn btn-outline" up items={always} title="Больше не спрашивать о таком">
            {site ? "Весь сайт" : action.rule ? "Всегда в папке" : "Всегда в треде"}{" "}
            <Icon name="down" size={12} />
          </Menu>
        )}
        <span className="spacer" />
        <button type="button" className="btn btn-quiet" onClick={() => answer("decline")}>
          Отказать <kbd>Esc</kbd>
        </button>
      </div>
    </section>
  );
}

/** Вопрос агента (ask_user, P2-07): варианты, свой ответ или «пусть решит сам». */
export function QuestionPanel({ request, store }: { request: QuestionRequest; store: HarnessStore }) {
  const [text, setText] = useState("");
  const answer = (a: { answer?: string; skipped?: boolean }) =>
    store.answerQuestion(request.threadId, request.requestId, a);
  return (
    <section className="ask question" aria-label="Вопрос агента">
      <header>
        <span className="ask-tile">
          <Icon name="ask" size={19} />
        </span>
        <div>
          <p>Агент спрашивает</p>
          <h2>{request.question}</h2>
        </div>
      </header>
      {request.options?.length ? (
        <div className="ask-options">
          {request.options.map((o) => (
            <button key={o} type="button" className="btn btn-outline" onClick={() => answer({ answer: o })}>
              {o}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="ask-actions"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) answer({ answer: text.trim() });
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Свой ответ"
          aria-label="Ответ агенту"
        />
        <button type="submit" className="btn btn-ask" disabled={!text.trim()}>
          Ответить
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => answer({ skipped: true })}>
          Пусть решит сам
        </button>
      </form>
    </section>
  );
}

/** Заданный вопрос в ленте — уже с ответом. */
export function AnsweredQuestion({ item }: { item: Extract<Item, { type: "toolCall" }> }) {
  if (item.status === "pending" || item.status === "running") return null; // он ещё над полем ввода
  let question = "";
  try {
    question = String((JSON.parse(item.arguments) as { question?: unknown }).question ?? "");
  } catch {
    // аргументы ещё приходят
  }
  const a = item.metadata?.answer;
  const result =
    typeof a === "string" ? a : item.status === "completed" ? "Без ответа: агент решил сам" : "Вопрос снят";
  return (
    <div className="qa">
      <Icon name="ask" size={15} />
      <div>
        <p className="muted">{question}</p>
        <p>{result}</p>
      </div>
    </div>
  );
}
