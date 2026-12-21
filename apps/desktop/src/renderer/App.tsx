import type { ApprovalDecision, Item, TurnMode } from "@harness/protocol";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { HarnessStore, Snapshot } from "./connection.js";
import {
  type ApprovalRequest,
  activeTurn,
  DECISION_LABEL,
  type ItemView,
  itemText,
  type ThreadView,
} from "./state.js";

const STATUS_LABEL: Record<Snapshot["status"], string> = {
  connecting: "подключение…",
  online: "онлайн",
  reconnecting: "переподключение…",
  error: "ошибка",
};

export function App({ store }: { store: HarnessStore }) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const view = snap.currentId ? snap.views[snap.currentId] : undefined;
  return (
    <div className="app">
      <Sidebar snap={snap} store={store} />
      <main className="main">
        <header className="header">
          <div className="title">
            {view ? (
              <>
                <strong>{view.thread.title}</strong>
                <span className="muted"> · {view.thread.cwd}</span>
              </>
            ) : (
              <strong>local_harness</strong>
            )}
          </div>
          <div className={`status status-${snap.status}`} title={snap.error ?? ""}>
            ● {STATUS_LABEL[snap.status]}
            {view ? <span className="muted"> · {view.thread.model}</span> : null}
          </div>
        </header>
        {view ? (
          <Chat view={view} store={store} />
        ) : (
          <div className="empty">
            <p>Выбери тред слева или создай новый: агент работает в выбранной папке.</p>
            {snap.error ? <p className="error">{snap.error}</p> : null}
          </div>
        )}
      </main>
    </div>
  );
}

function Sidebar({ snap, store }: { snap: Snapshot; store: HarnessStore }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [path, setPath] = useState("");
  const create = async (cwd: string | null) => {
    if (!cwd) return;
    setBusy(true);
    try {
      await store.newThread(cwd);
      setAsking(false);
      setPath("");
    } catch (e) {
      window.alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // в Electron — системный диалог выбора папки; в браузере (dev, проверка UI) — поле ввода пути
  const start = async () => (window.harness ? create(await window.harness.pickFolder()) : setAsking(true));
  return (
    <aside className="sidebar">
      <button
        type="button"
        className="primary wide"
        onClick={() => void start()}
        disabled={busy || snap.status !== "online"}
      >
        + Новый тред
      </button>
      {asking ? (
        <form
          className="new-thread"
          onSubmit={(e) => {
            e.preventDefault();
            void create(path.trim());
          }}
        >
          <input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="/абсолютный/путь/к/папке"
            aria-label="Рабочая папка"
          />
          <button type="submit" disabled={!path.trim() || busy}>
            Создать
          </button>
        </form>
      ) : null}
      <nav className="threads">
        {snap.threads.map((t) => (
          <button
            type="button"
            key={t.id}
            className={`thread ${t.id === snap.currentId ? "active" : ""}`}
            onClick={() => void store.open(t.id)}
            title={t.cwd}
          >
            <span className="thread-title">{t.title}</span>
            <span className="thread-cwd">{t.cwd}</span>
          </button>
        ))}
        {snap.threads.length === 0 ? <p className="muted small">Тредов пока нет</p> : null}
      </nav>
    </aside>
  );
}

function Chat({ view, store }: { view: ThreadView; store: HarnessStore }) {
  const bottom = useRef<HTMLDivElement>(null);
  const turn = activeTurn(view);
  const approvals = Object.values(view.approvals);
  const lastItem = view.order.at(-1);
  const lastText = lastItem ? itemText(view.items[lastItem] as ItemView) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: прокрутка при каждом новом элементе и тексте
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [view.order.length, lastText.length, approvals.length]);
  const failed = Object.values(view.turns).filter((t) => t.status === "failed" && t.error);
  return (
    <>
      <section className="timeline">
        {view.order.map((id) => {
          const iv = view.items[id];
          return iv ? <ItemCard key={id} iv={iv} view={view} store={store} /> : null;
        })}
        {failed.map((t) => (
          <div key={t.id} className="notice error">
            Ход завершился ошибкой: {t.error}
          </div>
        ))}
        {turn?.status === "running" ? <div className="working">агент работает…</div> : null}
        <div ref={bottom} />
      </section>
      <Composer busy={Boolean(turn)} store={store} disabled={view.thread.archived} />
    </>
  );
}

function ItemCard({ iv, view, store }: { iv: ItemView; view: ThreadView; store: HarnessStore }) {
  const i = iv.item;
  switch (i.type) {
    case "userMessage":
      return <UserMessage text={i.text} itemId={i.id} busy={Boolean(activeTurn(view))} store={store} />;
    case "snapshot":
      return null; // точка восстановления: видна через «Откатить сюда»
    case "agentMessage": {
      const text = itemText(iv);
      // пустой ответ рядом с вызовами инструментов (модель вернула только пробелы) не показываем
      if (iv.done && !text.trim()) return null;
      return <div className="msg agent">{text || "…"}</div>;
    }
    case "reasoning":
      return (
        <details className="reasoning">
          <summary>💭 Рассуждения</summary>
          <div className="pre">{itemText(iv)}</div>
        </details>
      );
    case "toolCall":
      return <ToolCard iv={iv} item={i} />;
    case "fileChange":
      return <FileCard item={i} />;
    case "approvalRequest": {
      const pending = view.approvals[i.requestId];
      return <ApprovalCard item={i} pending={pending} store={store} threadId={view.thread.id} />;
    }
    case "compaction":
      if (i.kind === "summary" || i.kind === undefined) {
        return (
          <details className="divider">
            <summary>
              история сжата в резюме: {i.tokensBefore} → {i.tokensAfter} токенов
            </summary>
            <div className="pre">{i.summary}</div>
          </details>
        );
      }
      return (
        <div className="divider">
          старые результаты инструментов свёрнуты: {i.tokensBefore} → {i.tokensAfter} токенов
        </div>
      );
    case "instructions": {
      // снимок без файлов (только окружение) не показываем
      if (i.kind === "snapshot" && i.files.length === 0) return null;
      const names = i.files.map((f) => f.path.split("/").slice(-2).join("/")).join(", ");
      return (
        <details className="divider">
          <summary>
            {i.kind === "snapshot" ? `инструкции проекта: ${names}` : "инструкции проекта изменились"}
          </summary>
          <div className="pre">{i.text}</div>
        </details>
      );
    }
  }
}

function UserMessage({
  text,
  itemId,
  busy,
  store,
}: {
  text: string;
  itemId: string;
  busy: boolean;
  store: HarnessStore;
}) {
  const rewind = async () => {
    const ok = window.confirm(
      "Откатить сюда?\n\nФайлы папки вернутся к состоянию до этого сообщения, а оно и всё после него уйдёт из истории. Текст сообщения вернётся в поле ввода.",
    );
    if (!ok) return;
    try {
      const warning = await store.rewind(itemId);
      if (warning) window.alert(warning);
    } catch (e) {
      window.alert((e as Error).message);
    }
  };
  const fork = async () => {
    try {
      await store.fork(itemId);
    } catch (e) {
      window.alert((e as Error).message);
    }
  };
  return (
    <div className="msg user">
      {text}
      <div className="msg-actions">
        <button
          type="button"
          disabled={busy}
          onClick={() => void rewind()}
          title="Файлы и история — как до этого сообщения"
        >
          ↩ Откатить сюда
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void fork()}
          title="Новый тред с историей до этого сообщения"
        >
          ⑂ Ветка отсюда
        </button>
      </div>
    </div>
  );
}

function shortArgs(args: string): string {
  try {
    const a = JSON.parse(args) as Record<string, unknown>;
    const v =
      a.command ?? a.path ?? a.pattern ?? (Array.isArray(a.todos) ? `${a.todos.length} шагов` : undefined);
    return typeof v === "string" ? v : JSON.stringify(a);
  } catch {
    return args;
  }
}

const STATUS_ICON = { pending: "⏳", running: "⏳", completed: "✓", failed: "✗" } as const;

function ToolCard({ iv, item }: { iv: ItemView; item: Extract<Item, { type: "toolCall" }> }) {
  const out = item.content ?? iv.output;
  return (
    <details className={`tool tool-${item.status}`} open={item.status === "failed"}>
      <summary>
        <span className="icon">{STATUS_ICON[item.status]}</span>
        <span className="tool-name">{item.tool}</span>
        <span className="tool-args">{shortArgs(item.arguments)}</span>
        {item.repaired ? <span className="badge">ремонт</span> : null}
      </summary>
      {out ? <pre className="pre output">{out}</pre> : null}
    </details>
  );
}

function FileCard({ item }: { item: Extract<Item, { type: "fileChange" }> }) {
  const lines = useMemo(
    () =>
      (item.diff ?? "")
        .split("\n")
        .filter((l) => !l.startsWith("---") && !l.startsWith("+++"))
        .map((text, id) => ({
          id,
          text,
          cls: text.startsWith("+")
            ? "add"
            : text.startsWith("-")
              ? "del"
              : text.startsWith("@@")
                ? "hunk"
                : "",
        })),
    [item.diff],
  );
  return (
    <details className="file">
      <summary>
        <span className="icon">±</span>
        <span className="tool-name">{item.kind}</span>
        <span className="tool-args">{item.path}</span>
      </summary>
      {item.diff ? (
        <pre className="pre diff">
          {lines.map((l) => (
            <div key={l.id} className={l.cls}>
              {l.text || " "}
            </div>
          ))}
        </pre>
      ) : null}
    </details>
  );
}

function ApprovalCard({
  item,
  pending,
  store,
  threadId,
}: {
  item: Extract<Item, { type: "approvalRequest" }>;
  pending: ApprovalRequest | undefined;
  store: HarnessStore;
  threadId: string;
}) {
  const answer = (d: ApprovalDecision) => store.answerApproval(threadId, item.requestId, d);
  return (
    <div className={`approval ${pending ? "approval-pending" : ""}`}>
      <div className="approval-head">🔐 Нужно разрешение</div>
      <div className="approval-summary">{item.action.summary}</div>
      {item.action.detail && !item.action.summary.includes(item.action.detail) ? (
        <pre className="pre">{item.action.detail}</pre>
      ) : null}
      {pending ? (
        <div className="actions">
          <button type="button" className="primary" onClick={() => answer("accept")}>
            Разрешить
          </button>
          <button type="button" onClick={() => answer("acceptForSession")}>
            Всегда в этой сессии
          </button>
          {item.action.rule ? (
            <button
              type="button"
              title={`Сохранить правило «${item.action.rule}» для этой папки в ~/.harness/config.json`}
              onClick={() => answer("acceptAlways")}
            >
              Всегда для папки
            </button>
          ) : null}
          <button type="button" onClick={() => answer("decline")}>
            Отказать
          </button>
          <button type="button" className="danger" onClick={() => answer("cancel")}>
            Отменить ход
          </button>
        </div>
      ) : (
        <div className="muted small">{item.decision ? DECISION_LABEL[item.decision] : "ожидает ответа…"}</div>
      )}
    </div>
  );
}

function Composer({ busy, store, disabled }: { busy: boolean; store: HarnessStore; disabled: boolean }) {
  const [text, setText] = useState("");
  const draft = useSyncExternalStore(store.subscribe, () => store.getSnapshot().draft);
  useEffect(() => {
    if (draft === null) return;
    const d = store.takeDraft();
    if (d !== null) setText(d);
  }, [draft, store]);
  const send = async (mode: TurnMode) => {
    const t = text.trim();
    if (!t) return;
    setText("");
    try {
      await store.send(t, mode);
    } catch (e) {
      setText(t);
      window.alert((e as Error).message);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(busy ? "steer" : "queue");
    }
  };
  return (
    <footer className="composer">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        placeholder={
          busy
            ? "Уточнить по ходу (Enter) — агент учтёт на следующем шаге"
            : "Что сделать? (Enter — отправить, Shift+Enter — новая строка)"
        }
        rows={3}
        disabled={disabled}
        aria-label="Сообщение агенту"
      />
      <div className="composer-actions">
        {busy ? (
          <>
            <button type="button" onClick={() => void send("steer")} disabled={!text.trim()}>
              Вмешаться
            </button>
            <button type="button" onClick={() => void send("queue")} disabled={!text.trim()}>
              В очередь
            </button>
            <button type="button" className="danger" onClick={() => void store.interrupt()}>
              ■ Стоп
            </button>
          </>
        ) : (
          <button
            type="button"
            className="primary"
            onClick={() => void send("queue")}
            disabled={!text.trim() || disabled}
          >
            Отправить
          </button>
        )}
      </div>
    </footer>
  );
}
