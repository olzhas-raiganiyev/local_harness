import { fitEffort, type Item, type ThreadInfo, type TokenUsage } from "@harness/protocol";
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnsweredQuestion, ApprovalPanel, QuestionPanel } from "./Ask.js";
import { browserBridge, type PageInfo } from "./browser.js";
import { Composer } from "./Composer.js";
import type { HarnessStore, ModelInfo } from "./connection.js";
import { TurnChanges } from "./Files.js";
import { averageSpeed, baseName, duration, folderOf, speedText, usageText, usageTitle } from "./format.js";
import { Icon, Spinner } from "./icons.js";
import { OpenLog } from "./log.js";
import { type Lost, lostTitle } from "./lost.js";
import { Markdown } from "./Markdown.js";
import { MemoryCard } from "./MemoryPanel.js";
import { activeTurn, itemText, lastUsage, type ThreadView, waitedMs } from "./state.js";
import type { Block } from "./timeline.js";
import { UserMessage } from "./UserMessage.js";
import { showError, showInfo, useNow } from "./ui.js";
import { PlanCard, WorkBlock } from "./Work.js";

/** Насколько близко к концу лента ещё считается прокрученной до конца. */
const NEAR = 80;
/** Что отправляет «Продолжить»: видно в чате как обычное сообщение. */
const CONTINUE_TEXT = "Продолжай";

export function Chat({
  view,
  blocks,
  info,
  model,
  store,
  onReview,
  page,
  onShowPage,
}: {
  view: ThreadView;
  blocks: Block[];
  info: ThreadInfo | undefined;
  model: ModelInfo | null;
  store: HarnessStore;
  onReview: (turnId: string) => void;
  /** Открытая страница этого чата (P5-06). */
  page?: PageInfo | undefined;
  /** Открыть панель «Браузер»; нет — она уже открыта. */
  onShowPage?: (() => void) | undefined;
}) {
  const scroller = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // лента идёт за ответом, пока человек сам не ушёл вверх
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const toEnd = useCallback(() => {
    const s = scroller.current;
    if (s) s.scrollTop = s.scrollHeight;
  }, []);
  useLayoutEffect(() => {
    toEnd();
    const s = scroller.current;
    const c = content.current;
    if (!s || !c) return;
    const ro = new ResizeObserver(() => stick.current && toEnd());
    ro.observe(c);
    ro.observe(s);
    return () => ro.disconnect();
  }, [toEnd]);
  // своё новое сообщение показываем всегда
  const users = blocks.filter((b) => b.type === "user" || b.type === "queued").length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: прокрутка на каждое новое сообщение
  useEffect(() => {
    stick.current = true;
    setAway(false);
    toEnd();
  }, [users]);

  const turn = activeTurn(view);
  const busy = Boolean(turn);
  const approvals = Object.values(view.approvals);
  const questions = Object.values(view.questions);
  const approval = approvals[0];
  const question = questions[0];
  const canUndo = approval
    ? view.order.some((id) => {
        const i = view.items[id]?.item;
        return i?.type === "snapshot" && i.turnId === approval.turnId && Boolean(i.tree) && !i.error;
      })
    : false;
  const mode = view.thread.mode ?? "build";
  return (
    <div className="chat">
      <section
        className="timeline"
        aria-label="Переписка"
        ref={scroller}
        onScroll={(e) => {
          const s = e.currentTarget;
          stick.current = s.scrollHeight - s.scrollTop - s.clientHeight < NEAR;
          setAway(!stick.current);
        }}
      >
        <div className="column" ref={content}>
          {blocks.map((b) => (
            <BlockView
              key={`${b.type}:${b.id}`}
              block={b}
              busy={busy}
              archived={view.thread.archived}
              cwd={view.thread.cwd}
              store={store}
              onReview={onReview}
            />
          ))}
          {turn?.status === "running" ? (
            <LiveStatus
              since={turn.startedAt ?? info?.since}
              waited={waitedMs(view, turn.id)}
              usage={info?.usage}
              waiting={Boolean(approval || question)}
              held={page?.human ? page.chat : undefined}
            />
          ) : null}
        </div>
      </section>
      <div className="dock">
        {away ? (
          <button
            type="button"
            className="to-end"
            aria-label="К последнему сообщению"
            title="К последнему сообщению"
            onClick={() => {
              stick.current = true;
              setAway(false);
              toEnd();
            }}
          >
            <Icon name="down" />
          </button>
        ) : null}
        {approval ? (
          <ApprovalPanel
            key={approval.requestId}
            request={approval}
            more={approvals.length - 1}
            folder={baseName(folderOf(view.thread))}
            canUndo={canUndo}
            onShowPage={page && onShowPage}
            store={store}
          />
        ) : question ? (
          <QuestionPanel key={question.requestId} request={question} store={store} />
        ) : null}
        {view.thread.archived ? (
          <p className="archived">Тред в архиве: его можно читать, но писать в него уже нельзя.</p>
        ) : (
          <Composer
            draftKey={view.thread.id}
            busy={busy}
            disabled={false}
            store={store}
            mode={mode}
            placeholder={
              busy
                ? "Уточнить по ходу: агент учтёт на следующем шаге"
                : mode === "plan"
                  ? "Что спланировать? Файлы агент не изменит"
                  : "Ответить или уточнить"
            }
            onMode={(m) => {
              if (m === mode) return;
              store.setMode(m).then(() => busy && showInfo("Режим сменится со следующего хода"), showError);
            }}
            web={view.thread.web === true}
            onWeb={(on) => {
              store
                .setWeb(on)
                .then(
                  () => busy && showInfo(`Интернет ${on ? "включится" : "выключится"} со следующего хода`),
                  showError,
                );
            }}
            onSend={(text, how, files) => store.send(text, how, files)}
            onStop={() => void store.interrupt().catch(showError)}
            thinking={
              model && {
                efforts: model.efforts,
                effort: fitEffort(view.thread.effort ?? model.effort, model.efforts),
                onChange: (e) => {
                  store
                    .setEffort(e)
                    .then(() => busy && showInfo("Режим рассуждений сменится со следующего хода"), showError);
                },
              }
            }
            // после перезапуска ядро скорости не помнит: берём среднюю за последний ход
            speed={info?.speed ?? averageSpeed(lastUsage(view))}
            context={info?.context}
          />
        )}
      </div>
    </div>
  );
}

function LiveStatus({
  since,
  waited,
  usage,
  waiting,
  held,
}: {
  since: string | undefined;
  waited: number;
  usage: TokenUsage | undefined;
  waiting: boolean;
  /** Чат, страницей которого управляет человек. */
  held: string | undefined;
}) {
  const now = useNow(!waiting);
  if (waiting)
    return (
      <div className="live waiting">
        <span className="dot" /> Ждёт твоего ответа
      </div>
    );
  if (held)
    return (
      <div className="live waiting">
        <span className="dot" /> Страницей управляешь ты
        <button
          type="button"
          className="text-btn strong"
          onClick={() => browserBridge()?.control(held, false)}
        >
          Вернуть агенту
        </button>
      </div>
    );
  return (
    <div className="live">
      <Spinner />
      <span>
        Работает{since ? ` · ${duration(Math.max(0, now - Date.parse(since) - waited))}` : ""}
        <Tokens usage={usage} />
      </span>
    </div>
  );
}

function Tokens({ usage }: { usage: TokenUsage | undefined }) {
  return usage ? <span title={usageTitle(usage)}> · {usageText(usage)}</span> : null;
}

const BlockView = memo(function BlockView({
  block: b,
  busy,
  archived,
  cwd,
  store,
  onReview,
}: {
  block: Block;
  busy: boolean;
  archived: boolean;
  cwd: string;
  store: HarnessStore;
  onReview: (turnId: string) => void;
}) {
  switch (b.type) {
    case "user":
      return <UserMessage iv={b.iv} busy={busy} archived={archived} store={store} />;
    case "text":
      return itemText(b.iv).trim() ? <Markdown text={itemText(b.iv)} /> : null;
    case "work":
      return <WorkBlock block={b} />;
    case "plan":
      return <PlanCard item={b.item} />;
    case "memory":
      return b.iv.item.type === "toolCall" ? <MemoryCard item={b.iv.item} store={store} /> : null;
    case "question":
      return b.iv.item.type === "toolCall" ? <AnsweredQuestion item={b.iv.item} /> : null;
    case "changes":
      return (
        <TurnChanges
          turnId={b.turnId}
          newest={b.newest}
          cwd={cwd}
          busy={busy}
          store={store}
          onReview={() => onReview(b.turnId)}
        />
      );
    case "lost":
      return <LostFiles lost={b.lost} />;
    case "spent": {
      const speed = averageSpeed(b.usage);
      return (
        <p className="spent">
          Всего {duration(b.ms)}
          <Tokens usage={b.usage} />
          {speed ? <span title={b.usage && usageTitle(b.usage)}> · в среднем {speedText(speed)}</span> : null}
        </p>
      );
    }
    case "queued":
      return (
        <div className="user queued">
          <div className="bubble">{b.text}</div>
          <span className="muted">в очереди</span>
        </div>
      );
    case "failed":
      return (
        <div className="failed" role="alert">
          <Icon name="warn" />
          <div>
            <strong>Ход остановился из-за ошибки</strong>
            <p>{b.error || "Причина неизвестна."}</p>
            <LogLink />
          </div>
        </div>
      );
    case "stopped":
      return <p className="note">Остановлено</p>;
    case "limit":
      return <StepLimit steps={b.steps} open={b.newest && !archived} busy={busy} store={store} />;
    case "note":
      return <Note item={b.iv.item} />;
  }
});

/** Закончились шаги (P6-01): «Продолжить» — обычное сообщение в этот же чат, история остаётся. */
function StepLimit({
  steps,
  open,
  busy,
  store,
}: {
  steps: number;
  open: boolean;
  busy: boolean;
  store: HarnessStore;
}) {
  const [sent, setSent] = useState(false);
  const limit = `Предел — ${steps} шагов на одно сообщение`;
  if (!open)
    return (
      <p className="note" title={limit}>
        Закончились шаги
      </p>
    );
  return (
    <section className="limit" aria-label="Закончились шаги">
      <div>
        <strong>Закончились шаги</strong>
        <p title={limit}>Агент дошёл до предела. Задача может быть не закончена.</p>
      </div>
      <button
        type="button"
        className="btn btn-primary"
        disabled={busy || sent}
        onClick={() => {
          setSent(true);
          store.send(CONTINUE_TEXT, "queue").catch((e) => {
            setSent(false);
            showError(e);
          });
        }}
      >
        Продолжить
      </button>
    </section>
  );
}

/** Ошибка в чате — одна строка; попытки и подробности — в журнале. */
function LogLink() {
  const openLog = useContext(OpenLog);
  return (
    <button type="button" className="link" onClick={() => openLog("model")}>
      Подробности в журнале
    </button>
  );
}

/** Итог хода не должен молчать о пропаже, даже если агент пишет «готово». */
function LostFiles({ lost }: { lost: Lost }) {
  const names = lost.files.slice(0, 3).map((f) => f.path.split("/").at(-1));
  const rest = lost.count - names.length;
  return (
    <details className="lost">
      <summary>
        <Icon name="warn" size={15} />
        <strong>{lostTitle(lost)}</strong>
        <span className="lost-names">
          {names.join(", ")}
          {rest > 0 ? ` и ещё ${rest}` : ""}
        </span>
        <Icon name="chev" size={13} />
      </summary>
      <p className="muted">
        Содержимого больше нет в папке. Вернуть можно кнопкой «Откатить» или в «Изменениях».
      </p>
      <ul>
        {lost.files.map((f) => (
          <li key={f.path}>{f.path}</li>
        ))}
        {lost.count > lost.files.length ? <li>и ещё {lost.count - lost.files.length}</li> : null}
      </ul>
    </details>
  );
}

function Note({ item: i }: { item: Item }) {
  if (i.type === "revert")
    return (
      <p className="note">
        {i.scope === "turn" ? "Изменения хода откачены" : "Откачено"}: {i.paths.join(", ")}
      </p>
    );
  if (i.type === "modeSwitch") return <p className="note">Режим: {i.mode === "plan" ? "план" : "сборка"}</p>;
  if (i.type === "webSwitch") return <p className="note">Интернет {i.on ? "включён" : "выключен"}</p>;
  if (i.type !== "compaction") return null;
  const n = (x: number) => x.toLocaleString("ru");
  const size = `${n(i.tokensBefore)} → ${n(i.tokensAfter)} токенов`;
  if (i.kind === "prune") return <p className="note">Старые результаты свёрнуты: {size}</p>;
  return (
    <details className="note">
      <summary>Начало разговора сжато в резюме: {size}</summary>
      <Markdown text={i.summary} />
    </details>
  );
}
