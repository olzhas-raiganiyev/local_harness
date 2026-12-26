import {
  isTrouble,
  type LogBody,
  type LogEntry,
  type LogFilter,
  type LogGroup,
  type LogMessage,
  logFacts,
  logNote,
  logText,
  logTitle,
  prettyArguments,
  roleName,
} from "@harness/protocol";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HarnessStore, Snapshot } from "./connection.js";
import { threadTitle } from "./format.js";
import { Icon, type IconName, Spinner } from "./icons.js";
import { cleanFilter, clock, firstLine, GROUPS, groupDays, joinEntries, logBridge } from "./log.js";
import { copyText, Menu, showError, showInfo } from "./ui.js";

/** С чем открыли журнал: из чата — сразу с его записями. */
export interface LogStart {
  threadId?: string | undefined;
  group?: LogGroup | undefined;
}

/** Сколько записей просить за раз и как часто смотреть, нет ли новых. */
const PAGE = 100;
const EVERY_MS = 2000;

interface List {
  entries: LogEntry[];
  next: string | undefined;
  state: "loading" | "ready" | "failed";
  error?: string;
}
const EMPTY: List = { entries: [], next: undefined, state: "loading" };

/** Список под фильтром: первая страница, «раньше», новые записи по мере появления. */
function useLog(store: HarnessStore, filter: LogFilter, online: boolean): [List, () => void] {
  const [list, setList] = useState<List>(EMPTY);
  const turn = useRef(0);
  const load = useCallback(
    async (before?: string) => {
      const mine = before ? turn.current : ++turn.current;
      setList((l) => (before ? { ...l, state: "loading" } : EMPTY));
      try {
        // редкие записи ищутся по частям: пока страница пуста, спрашиваем дальше
        let next = before;
        let got = 0;
        do {
          const page = await store.log({ ...filter, limit: PAGE, ...(next ? { before: next } : {}) });
          if (turn.current !== mine) return;
          next = page.next;
          got += page.entries.length;
          const state = next && got < PAGE / 2 ? "loading" : "ready";
          setList((l) => ({ entries: joinEntries(l.entries, page.entries), next, state }));
        } while (next && got < PAGE / 2);
      } catch (e) {
        if (turn.current === mine) setList((l) => ({ ...l, state: "failed", error: (e as Error).message }));
      }
    },
    [store, filter],
  );
  useEffect(() => {
    if (online) void load();
  }, [load, online]);
  const newest = list.entries[0]?.id;
  const ready = list.state === "ready";
  useEffect(() => {
    if (!online || !ready) return;
    const mine = turn.current;
    const t = setInterval(async () => {
      if (document.hidden) return;
      const page = await store
        .log({ ...filter, limit: 500, ...(newest ? { after: newest } : {}) })
        .catch(() => undefined);
      if (page?.entries.length && turn.current === mine)
        setList((l) => ({ ...l, entries: joinEntries(page.entries, l.entries) }));
    }, EVERY_MS);
    return () => clearInterval(t);
  }, [store, filter, newest, ready, online]);
  return [list, () => void load(list.next)];
}

export function LogView({
  snap,
  store,
  start,
  onOpen,
}: {
  snap: Snapshot;
  store: HarnessStore;
  start: LogStart;
  onOpen: (threadId: string) => void;
}) {
  const [group, setGroup] = useState(start.group);
  const [threadId, setThreadId] = useState(start.threadId);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(typed), typed ? 250 : 0);
    return () => clearTimeout(t);
  }, [typed]);
  const filter = useMemo(() => cleanFilter({ group, threadId, query }), [group, threadId, query]);
  const online = snap.status === "online";
  const [list, older] = useLog(store, filter, online);
  const [chosen, setChosen] = useState<string>();
  const rows = useRef<HTMLDivElement>(null);
  const titleOf = (id: string, known?: string) => {
    const t = snap.threads.find((x) => x.id === id);
    return t ? threadTitle(t, snap.info[id]) : (known ?? "Чат из архива");
  };
  const days = groupDays(list.entries);
  const move = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const at = list.entries.findIndex((x) => x.id === chosen);
    const to = list.entries[Math.min(list.entries.length - 1, Math.max(0, at + step))];
    if (!to) return;
    setChosen(to.id);
    rows.current?.querySelector<HTMLElement>(`[data-id="${to.id}"]`)?.focus();
  };
  const save = async () => {
    try {
      if (await logBridge()?.save(filter)) showInfo("Журнал сохранён. В нём есть тексты переписки");
    } catch (e) {
      showError(e);
    }
  };
  const chats = snap.threads.slice(0, 20);
  const filtered = Boolean(group || threadId || query);
  return (
    <div className={`log${chosen ? " has-record" : ""}`}>
      <div className="log-bar">
        <fieldset className="segments" aria-label="Какие записи показать">
          {GROUPS.map((g) => (
            <button
              key={g.label}
              type="button"
              aria-pressed={group === g.key}
              onClick={() => setGroup(g.key)}
            >
              {g.label}
            </button>
          ))}
        </fieldset>
        <Menu
          className={`chip log-chat${threadId ? " on" : ""}`}
          title="Записи одного чата"
          items={[
            {
              key: "all",
              label: "Все чаты",
              checked: !threadId,
              onSelect: () => setThreadId(undefined),
            },
            ...(threadId && !chats.some((t) => t.id === threadId)
              ? [{ key: threadId, label: titleOf(threadId), checked: true, onSelect: () => {} }]
              : []),
            ...chats.map((t) => ({
              key: t.id,
              label: titleOf(t.id),
              checked: t.id === threadId,
              onSelect: () => setThreadId(t.id),
            })),
          ]}
        >
          <span className="chip-text">{threadId ? titleOf(threadId) : "Все чаты"}</span>
          <Icon name="down" size={12} />
        </Menu>
        <label className="log-find">
          <Icon name="search" size={15} />
          <input
            type="search"
            value={typed}
            maxLength={200}
            placeholder="Найти в записях"
            aria-label="Найти в записях"
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        {logBridge() ? (
          <button
            type="button"
            className="btn log-save"
            disabled={!list.entries.length}
            title={filtered ? "Сохранить то, что сейчас в списке" : "Весь журнал одним текстовым файлом"}
            onClick={() => void save()}
          >
            Сохранить в файл
          </button>
        ) : null}
      </div>
      <div className="log-split">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: стрелки ловит список, нажатия — кнопки внутри */}
        <div className="log-list" ref={rows} onKeyDown={move}>
          {days.map((d) => (
            <section key={d.day} aria-label={d.title}>
              <h2>{d.title}</h2>
              {d.entries.map((e) => (
                <Row key={e.id} entry={e} on={e.id === chosen} onChoose={setChosen} />
              ))}
            </section>
          ))}
          {list.state === "failed" ? <p className="log-hint error">{list.error}</p> : null}
          {list.state === "loading" && online ? (
            <p className="log-hint">
              <Spinner /> {list.entries.length ? "Ищу раньше…" : "Читаю журнал…"}
            </p>
          ) : null}
          {list.state === "ready" && !list.entries.length ? (
            <p className="log-hint">
              {filtered
                ? "Таких записей нет."
                : "Записей пока нет. Они появятся, как только ты напишешь агенту."}
            </p>
          ) : null}
          {list.next && list.state === "ready" ? (
            <button type="button" className="text-btn log-older" onClick={older}>
              Показать раньше
            </button>
          ) : null}
        </div>
        {chosen ? (
          <Record
            key={chosen}
            id={chosen}
            store={store}
            titleOf={titleOf}
            onChoose={setChosen}
            onOpen={onOpen}
          />
        ) : (
          <div className="log-about">
            <p>Выбери запись слева, и она откроется целиком.</p>
            <p>
              Журнал хранится 30 дней и только на этом Mac. Ключи и пароли, которые удалось узнать, заменены
              на •••.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function iconOf(e: LogEntry): IconName {
  if (isTrouble(e)) return "warn";
  switch (e.kind) {
    case "request":
      return "up";
    case "answer":
      return "in";
    case "tool":
      return "code";
    case "action":
      return "user";
    default:
      return "bolt";
  }
}

function Row({ entry, on, onChoose }: { entry: LogEntry; on: boolean; onChoose: (id: string) => void }) {
  const note = logNote(entry);
  return (
    <button
      type="button"
      data-id={entry.id}
      className={`log-item${on ? " active" : ""}${isTrouble(entry) ? " bad" : ""}`}
      aria-current={on ? "true" : undefined}
      onClick={() => onChoose(entry.id)}
    >
      <Icon name={iconOf(entry)} size={15} />
      <span className="log-item-text">
        <span className="log-item-title">{logTitle(entry)}</span>
        {note ? <span className="log-item-note">{note}</span> : null}
      </span>
      <time dateTime={entry.at}>{clock(entry.at)}</time>
    </button>
  );
}

/** Запись целиком. */
function Record({
  id,
  store,
  titleOf,
  onChoose,
  onOpen,
}: {
  id: string;
  store: HarnessStore;
  titleOf: (id: string, known?: string) => string;
  onChoose: (id: string | undefined) => void;
  onOpen: (threadId: string) => void;
}) {
  const [data, setData] = useState<{ entry: LogEntry; body: LogBody }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    store.logRecord(id).then(
      (r) => live && setData(r),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [store, id]);
  if (!data)
    return (
      <section className="log-record" aria-label="Запись">
        <p className="log-hint">{error || "Открываю…"}</p>
      </section>
    );
  const { body } = data;
  const chat = data.entry.threadId;
  const entry = chat ? { ...data.entry, threadTitle: titleOf(chat, data.entry.threadTitle) } : data.entry;
  const request = "request" in entry ? entry.request : undefined;
  return (
    <section className="log-record" aria-label="Запись">
      <header>
        <button
          type="button"
          className="icon-btn log-back"
          title="Назад к списку"
          aria-label="Назад к списку"
          onClick={() => onChoose(undefined)}
        >
          <Icon name="back" />
        </button>
        <h2>{logTitle(entry)}</h2>
        <span className="spacer" />
        <button
          type="button"
          className="icon-btn"
          title="Скопировать запись"
          aria-label="Скопировать запись"
          onClick={() => copyText(logText(entry, body))}
        >
          <Icon name="copy" />
        </button>
      </header>
      <dl className="log-facts">
        <div>
          <dt>Время</dt>
          <dd>{new Date(entry.at).toLocaleString("ru")}</dd>
        </div>
        {logFacts(entry).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>
              {k === "Чат" && chat ? (
                <button type="button" className="link" title="Открыть чат" onClick={() => onOpen(chat)}>
                  {v}
                </button>
              ) : (
                v
              )}
            </dd>
          </div>
        ))}
      </dl>
      {request ? (
        <button type="button" className="text-btn log-request" onClick={() => onChoose(request)}>
          <Icon name="up" size={14} /> Показать запрос
        </button>
      ) : null}
      <Body entry={entry} body={body} />
    </section>
  );
}

function Body({ entry, body }: { entry: LogEntry; body: LogBody }) {
  const messages = body.messages ?? [];
  const fresh = entry.kind === "request" ? entry.fresh : 0;
  const old = messages.slice(0, messages.length - fresh);
  return (
    <>
      {messages.length ? (
        <>
          {old.length ? <h3>Новое в этом запросе</h3> : <h3>Сообщения</h3>}
          {messages.slice(old.length).map((m, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: у сообщений запроса нет своих id, порядок не меняется
            <Message key={i} message={m} open={m.role !== "system"} />
          ))}
          {old.length ? (
            <Fold title="Было в прошлых запросах" hint={String(old.length)}>
              {old.map((m, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: см. выше
                <Message key={i} message={m} open={false} />
              ))}
            </Fold>
          ) : null}
        </>
      ) : null}
      {body.tools?.length ? (
        <Fold title="Инструменты, о которых знает модель" hint={String(body.tools.length)}>
          {body.tools.map((t) => (
            <Fold key={t.name} title={t.name} hint={firstLine(t.description)}>
              <p className="log-prose">{t.description}</p>
              <pre>{JSON.stringify(t.parameters, null, 2)}</pre>
            </Fold>
          ))}
        </Fold>
      ) : null}
      {body.reasoning ? (
        <Fold title="Рассуждения" hint={firstLine(body.reasoning)}>
          <p className="log-prose">{body.reasoning}</p>
        </Fold>
      ) : null}
      {body.text ? (
        <Part title={entry.kind === "answer" ? "Ответ" : "Текст"}>
          <p className="log-prose">{body.text}</p>
        </Part>
      ) : null}
      {body.calls?.map((c, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: порядок вызовов в записи не меняется
        <Part key={i} title={`Вызов ${c.name}`}>
          <pre>{prettyArguments(c.arguments) || "без аргументов"}</pre>
        </Part>
      ))}
      {body.arguments ? (
        <Part title="Аргументы">
          <pre>{prettyArguments(body.arguments) || "без аргументов"}</pre>
        </Part>
      ) : null}
      {body.output ? (
        <Part title="Результат">
          <pre>{body.output}</pre>
        </Part>
      ) : null}
      {body.files?.length ? (
        <Part title="Файлы">
          <pre>{body.files.join("\n")}</pre>
        </Part>
      ) : null}
      {body.stack ? (
        <Fold title="Где в программе это случилось">
          <pre>{body.stack}</pre>
        </Fold>
      ) : null}
    </>
  );
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <>
    <h3>{title}</h3>
    {children}
  </>
);

function Fold({
  title,
  hint,
  open = false,
  children,
}: {
  title: string;
  hint?: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="log-fold" open={open}>
      <summary>
        <Icon name="chev" size={13} />
        <span className="log-fold-title">{title}</span>
        {hint ? <span className="log-fold-hint">{hint}</span> : null}
      </summary>
      {children}
    </details>
  );
}

function Message({ message: m, open }: { message: LogMessage; open: boolean }) {
  const calls = m.calls ?? [];
  const hint = firstLine(m.text) || calls.map((c) => c.name).join(", ");
  return (
    <Fold title={roleName(m.role)} hint={hint} open={open}>
      {m.text ? <p className="log-prose">{m.text}</p> : null}
      {calls.map((c, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: порядок вызовов в сообщении не меняется
        <pre key={i}>{`${c.name}\n${prettyArguments(c.arguments)}`}</pre>
      ))}
      {m.files?.map((f) => (
        <pre key={f}>{f}</pre>
      ))}
    </Fold>
  );
}
