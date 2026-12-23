import type { AgentMode, ApprovalDecision, Item, TurnMode } from "@harness/protocol";
import {
  type ClipboardEvent,
  Fragment,
  type KeyboardEvent,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { addFiles, isVisual, resultFiles, shortPaths } from "./attachments.js";
import type { HarnessStore, Snapshot } from "./connection.js";
import { ipcErrorMessage } from "./errors.js";
import { FileChip, TurnFiles } from "./Files.js";
import { MemoryCard, MemoryPanel } from "./MemoryPanel.js";
import { memoryCard } from "./memory.js";
import { STATUS_LABEL as FILE_STATUS, initialReview, parseDiff, reviewReducer, totals } from "./review.js";
import {
  type ApprovalRequest,
  activeTurn,
  DECISION_LABEL,
  type ItemView,
  itemText,
  questionFor,
  type ThreadView,
} from "./state.js";
import { taskView } from "./task.js";

// xterm.js — сотни КБ: панель грузится отдельным чанком при первом открытии терминала
const TerminalPanel = lazy(() => import("./TerminalPanel.js").then((m) => ({ default: m.TerminalPanel })));

const TERMINAL_KEY = "harness.terminal.open";

const STATUS_LABEL: Record<Snapshot["status"], string> = {
  connecting: "подключение…",
  online: "онлайн",
  reconnecting: "переподключение…",
  error: "ошибка",
};

export function App({ store }: { store: HarnessStore }) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const view = snap.currentId ? snap.views[snap.currentId] : undefined;
  // терминал (P2-10): открыт/скрыт — общее для всех тредов, shell у каждого треда свой
  const [memory, setMemory] = useState(false);
  const [terminal, setTerminal] = useState(() => localStorage.getItem(TERMINAL_KEY) === "1");
  const toggleTerminal = useCallback((open?: boolean) => {
    setTerminal((was) => {
      const next = open ?? !was;
      localStorage.setItem(TERMINAL_KEY, next ? "1" : "0");
      return next;
    });
  }, []);
  useEffect(() => {
    // capture: xterm сам гасит клавиши, а Ctrl+` должен работать и из терминала
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.code === "Backquote") {
        e.preventDefault();
        e.stopPropagation();
        toggleTerminal();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [toggleTerminal]);
  return (
    <div className="app">
      <Sidebar snap={snap} store={store} onMemory={() => setMemory(true)} />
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
          <div className="header-right">
            {view ? (
              <button
                type="button"
                className="terminal-toggle"
                aria-pressed={terminal}
                title="Терминал в папке треда — Ctrl+`"
                onClick={() => toggleTerminal()}
              >
                ⌨ Терминал
              </button>
            ) : null}
            <div className={`status status-${snap.status}`} title={snap.error ?? ""}>
              ● {STATUS_LABEL[snap.status]}
              {view ? <span className="muted"> · {view.thread.model}</span> : null}
            </div>
          </div>
        </header>
        {view?.thread.worktree ? <WorktreeBar view={view} store={store} /> : null}
        {memory ? <MemoryPanel store={store} onClose={() => setMemory(false)} /> : null}
        {view ? (
          <Chat view={view} store={store} />
        ) : (
          <div className="empty">
            <p>Выбери тред слева или создай новый: агент работает в выбранной папке.</p>
            {snap.error ? <p className="error">{snap.error}</p> : null}
          </div>
        )}
        {view && terminal ? (
          <Suspense fallback={<div className="terminal terminal-off">Загрузка терминала…</div>}>
            <TerminalPanel thread={view.thread} onHide={() => toggleTerminal(false)} />
          </Suspense>
        ) : null}
      </main>
    </div>
  );
}

/** worktree треда (P2-09): ветка, состояние, «Слить» / «Удалить» / «Оставить». */
function WorktreeBar({ view, store }: { view: ThreadView; store: HarnessStore }) {
  const wt = view.thread.worktree;
  const [info, setInfo] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const running = Boolean(activeTurn(view));
  if (!wt) return null;
  if (wt.state !== "active") {
    const done: Record<Exclude<typeof wt.state, "active">, string> = {
      merged: `ветка ${wt.branch} слита в основную папку, worktree удалён`,
      removed: `worktree и ветка ${wt.branch} удалены`,
      kept: `ветка ${wt.branch} и папка ${wt.path} оставлены — слить или удалить можно через git`,
    };
    return (
      <div className="worktree-bar done">
        <span>⑂ {done[wt.state]}</span>
        <span className="muted small">тред в архиве</span>
      </div>
    );
  }
  const act = async (action: "status" | "merge" | "remove" | "keep") => {
    const ask: Record<typeof action, string> = {
      status: "",
      merge: `Слить ветку ${wt.branch} в текущую ветку основной папки?\n\nИзменения будут закоммичены от вашего имени, worktree и ветка удалены, тред уйдёт в архив.`,
      remove: `Удалить worktree и ветку ${wt.branch}?\n\nНеслитые изменения пропадут, тред уйдёт в архив.`,
      keep: `Оставить ветку ${wt.branch} и папку как есть, а тред убрать в архив?\n\nСлить или удалить можно будет вручную через git.`,
    };
    if (ask[action] && !window.confirm(ask[action])) return;
    setBusy(true);
    try {
      const r = await store.worktree(action);
      setInfo(r.message);
    } catch (e) {
      setInfo("");
      window.alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="worktree-bar">
      <span title={wt.path}>
        ⑂ <code>{wt.branch}</code>
        <span className="muted"> от {wt.baseBranch ?? wt.baseCommit.slice(0, 7)}</span>
      </span>
      {info ? <span className="muted small">{info}</span> : null}
      <span className="spacer" />
      <button type="button" disabled={busy} onClick={() => void act("status")}>
        Изменения?
      </button>
      <button type="button" className="primary" disabled={busy || running} onClick={() => void act("merge")}>
        Слить
      </button>
      <button type="button" disabled={busy || running} onClick={() => void act("keep")}>
        Оставить
      </button>
      <button type="button" className="danger" disabled={busy || running} onClick={() => void act("remove")}>
        Удалить
      </button>
    </div>
  );
}

function Sidebar({ snap, store, onMemory }: { snap: Snapshot; store: HarnessStore; onMemory: () => void }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [path, setPath] = useState("");
  const [worktree, setWorktree] = useState(false);
  const create = async (cwd: string | null) => {
    if (!cwd) return;
    setBusy(true);
    try {
      await store.newThread(cwd, { worktree });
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
      <label
        className="small worktree-opt"
        title="Тред работает в своём git worktree и ветке; основная папка не меняется, пока не нажмёшь «Слить»"
      >
        <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} /> ⑂ в
        отдельной ветке (worktree)
      </label>
      <nav className="threads">
        {snap.threads.map((t) => (
          <button
            type="button"
            key={t.id}
            className={`thread ${t.id === snap.currentId ? "active" : ""}`}
            onClick={() => void store.open(t.id)}
            title={t.cwd}
          >
            <span className="thread-title">
              {t.worktree ? "⑂ " : ""}
              {t.title}
            </span>
            <span className="thread-cwd">{t.cwd}</span>
          </button>
        ))}
        {snap.threads.length === 0 ? <p className="muted small">Тредов пока нет</p> : null}
      </nav>
      <button
        type="button"
        className="wide memory-open"
        onClick={onMemory}
        disabled={snap.status !== "online"}
      >
        🧠 Память и навыки
      </button>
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
  const [reviewTurn, setReviewTurn] = useState<string | null>(null);
  // ходы, где были изменяющие вызовы (есть снимок перед вызовом): под ними — «Изменения хода»
  const lastOfTurn = useMemo(() => {
    const mutated = new Set<string>();
    const last = new Map<string, string>();
    for (const id of view.order) {
      const it = view.items[id]?.item;
      if (!it) continue;
      last.set(it.turnId, id);
      if (it.type === "snapshot" && it.reason === "tool") mutated.add(it.turnId);
    }
    return new Map([...last].filter(([t]) => mutated.has(t)).map(([t, id]) => [id, t]));
  }, [view.order, view.items]);
  // файлы показываем под последним изменившим папку ходом: «после» для него — текущая папка
  const newest = [...lastOfTurn.values()].at(-1);
  return (
    <>
      <section className="timeline">
        {view.order.map((id) => {
          const iv = view.items[id];
          if (!iv) return null;
          const turnId = lastOfTurn.get(id);
          const done = turnId ? view.turns[turnId]?.status !== "running" : false;
          // Fragment, а не обёртка: скрытые элементы (снимки, пустые ответы) не дают пустых промежутков
          return (
            <Fragment key={id}>
              <ItemCard iv={iv} view={view} store={store} />
              {turnId && done ? (
                <button type="button" className="review-link" onClick={() => setReviewTurn(turnId)}>
                  ± Изменения хода
                </button>
              ) : null}
              {turnId && done && turnId === newest ? (
                <TurnFiles turnId={turnId} cwd={view.thread.cwd} store={store} />
              ) : null}
            </Fragment>
          );
        })}
        {failed.map((t) => (
          <div key={t.id} className="notice error">
            Ход завершился ошибкой: {t.error}
          </div>
        ))}
        {turn?.status === "running" ? <div className="working">агент работает…</div> : null}
        <div ref={bottom} />
      </section>
      <Composer
        busy={Boolean(turn)}
        store={store}
        disabled={view.thread.archived}
        mode={view.thread.mode ?? "build"}
      />
      {reviewTurn ? (
        <ReviewPanel
          key={reviewTurn}
          turnId={reviewTurn}
          cwd={view.thread.cwd}
          busy={Boolean(turn)}
          store={store}
          onClose={() => setReviewTurn(null)}
        />
      ) : null}
    </>
  );
}

/** Review-панель (P2-06): файлы хода, построчный diff, откат файла или всего хода. */
function ReviewPanel({
  turnId,
  cwd,
  busy,
  store,
  onClose,
}: {
  turnId: string;
  cwd: string;
  busy: boolean;
  store: HarnessStore;
  onClose: () => void;
}) {
  const [s, dispatch] = useReducer(reviewReducer, turnId, initialReview);
  const load = useCallback(async () => {
    try {
      const r = await store.review(turnId);
      dispatch({ type: "loaded", latest: r.latest, files: r.files });
    } catch (e) {
      dispatch({ type: "failed", error: (e as Error).message });
    }
  }, [store, turnId]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const file = s.files.find((f) => f.path === s.selected);
  const visual = Boolean(file && isVisual(file.path));
  const rows = useMemo(() => (file?.diff && !visual ? parseDiff(file.diff) : []), [file?.diff, visual]);
  const sum = totals(s.files);
  const later = s.latest ? "" : "\n\nЭто не последний ход: более поздние правки этих файлов тоже пропадут.";
  const revert = async (paths?: string[]) => {
    const what = paths ? `файл ${paths[0]}` : `все файлы хода (${s.files.length})`;
    if (
      !window.confirm(
        `Откатить ${what} к состоянию до хода?${later}\n\nИстория чата сохранится, агент узнает об откате.`,
      )
    )
      return;
    dispatch({ type: "busy" });
    try {
      const r = await store.revert(turnId, paths);
      dispatch({ type: "reverted", paths: r.reverted });
      await load();
    } catch (e) {
      dispatch({ type: "failed", error: (e as Error).message });
    }
  };
  return (
    <aside className="review" aria-label="Изменения хода">
      <header className="review-head">
        <strong>Изменения хода</strong>
        {s.status === "ready" ? (
          <span className="muted">
            {" "}
            · файлов {sum.files} · <span className="plus">+{sum.additions}</span>{" "}
            <span className="minus">−{sum.deletions}</span>
            {s.latest ? " · сравнение с текущей папкой" : ""}
          </span>
        ) : null}
        <span className="spacer" />
        <button
          type="button"
          className="danger"
          disabled={busy || s.busy || s.files.length === 0}
          onClick={() => void revert()}
          title="Все файлы, изменённые ходом, — как до хода"
        >
          ↩ Откатить ход
        </button>
        <button type="button" onClick={onClose} aria-label="Закрыть">
          ✕
        </button>
      </header>
      {s.status === "loading" ? <div className="muted pad">загрузка…</div> : null}
      {s.status === "error" ? <div className="error pad">{s.error}</div> : null}
      {s.status === "ready" && s.files.length === 0 ? (
        <div className="muted pad">
          {s.reverted.length
            ? "Все изменения хода откачены."
            : "Ход не изменил файлы (или изменения уже откачены)."}
        </div>
      ) : null}
      {s.files.length > 0 ? (
        <div className="review-body">
          <ul className="review-files">
            {s.files.map((f) => (
              <li key={f.path}>
                <button
                  type="button"
                  className={`review-file-btn${f.path === s.selected ? " selected" : ""}`}
                  onClick={() => dispatch({ type: "select", path: f.path })}
                  title={f.path}
                >
                  <span className={`badge ${f.status}`}>{FILE_STATUS[f.status]}</span>
                  <span className="path">{f.path}</span>
                  <span className="plus">+{f.additions}</span>
                  <span className="minus">−{f.deletions}</span>
                </button>
              </li>
            ))}
          </ul>
          <section className="review-diff">
            {file ? (
              <>
                <div className="review-file-head">
                  <span className="path">{file.path}</span>
                  <button
                    type="button"
                    disabled={busy || s.busy}
                    onClick={() => void revert([file.path])}
                    title="Этот файл — как до хода"
                  >
                    ↩ Откатить файл
                  </button>
                </div>
                {file.binary || visual ? (
                  <div className="muted pad">
                    {visual ? "Документ показан миниатюрой" : "Бинарный файл"}: построчного diff нет.
                    {resultFiles([file], cwd).map((p) => (
                      <FileChip key={p} path={p} />
                    ))}
                  </div>
                ) : null}
                {!file.binary && !visual && rows.length === 0 ? (
                  <div className="muted pad">Нет текстовых изменений.</div>
                ) : null}
                {rows.length ? (
                  <table className="diff-table">
                    <tbody>
                      {rows.map((r, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: строки diff не переставляются
                        <tr key={i} className={r.kind}>
                          <td className="no">{r.oldNo ?? ""}</td>
                          <td className="no">{r.newNo ?? ""}</td>
                          <td className="code">
                            {r.kind === "add" ? "+" : r.kind === "del" ? "−" : " "}
                            {r.text}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
                {file.truncated && !visual ? (
                  <div className="muted pad">diff обрезан: файл слишком большой.</div>
                ) : null}
              </>
            ) : null}
          </section>
        </div>
      ) : null}
    </aside>
  );
}

function ItemCard({ iv, view, store }: { iv: ItemView; view: ThreadView; store: HarnessStore }) {
  const i = iv.item;
  switch (i.type) {
    case "userMessage":
      return (
        <UserMessage
          text={i.text}
          files={i.attachments ?? []}
          itemId={i.id}
          busy={Boolean(activeTurn(view))}
          store={store}
        />
      );
    case "snapshot":
      return null; // точка восстановления: видна через «Откатить сюда»
    case "revert":
      return (
        <div className="divider">
          ↩ {i.scope === "turn" ? "изменения хода откачены" : "откачено"}: {i.paths.join(", ")}
        </div>
      );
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
      if (i.tool === "ask_user") return <AskCard item={i} view={view} store={store} />;
      if (i.tool === "task") return <TaskCard iv={iv} item={i} />;
      if (memoryCard(i)) return <MemoryCard item={i} store={store} />;
      return <ToolCard iv={iv} item={i} />;
    case "nudge":
      return null; // служебное сообщение модели; что она сохранила, видно по вызову
    case "modeSwitch":
      return <div className="divider">режим: {i.mode === "plan" ? "📋 план" : "🔨 сборка"}</div>;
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
      // дельта только памяти (P3-02): инструкции проекта ни при чём
      const memoryOnly = i.kind === "update" && /^\[(Память обновилась|Навыки обновились)\]/.test(i.text);
      const names = i.files.map((f) => f.path.split("/").slice(-2).join("/")).join(", ");
      return (
        <details className="divider">
          <summary>
            {i.kind === "snapshot"
              ? `инструкции проекта: ${names}`
              : memoryOnly
                ? "память или навыки обновились"
                : "инструкции проекта изменились"}
          </summary>
          <div className="pre">{i.text}</div>
        </details>
      );
    }
  }
}

function UserMessage({
  text,
  files,
  itemId,
  busy,
  store,
}: {
  text: string;
  files: string[];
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
      {files.length ? (
        <div className="file-chips">
          {files.map((p) => (
            <FileChip key={p} path={p} />
          ))}
        </div>
      ) : null}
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
      a.command ??
      a.path ??
      a.pattern ??
      a.query ??
      (Array.isArray(a.todos) ? `${a.todos.length} шагов` : undefined);
    return typeof v === "string" ? shortPaths(v) : JSON.stringify(a);
  } catch {
    return args;
  }
}

const STATUS_ICON = { pending: "⏳", running: "⏳", completed: "✓", failed: "✗" } as const;

/**
 * Субагент explore (task, P2-08): свёрнутая карточка — живой трейс вызовов субагента, потом отчёт.
 * Полный трейс хранится в метаданных вызова, отчёт — в результате.
 */
function TaskCard({ iv, item }: { iv: ItemView; item: Extract<Item, { type: "toolCall" }> }) {
  const view = taskView(item, iv.output);
  return (
    <details className={`tool task tool-${item.status}`}>
      <summary>
        <span className="icon">{STATUS_ICON[item.status]}</span>
        <span className="tool-name">🔎 explore</span>
        <span className="tool-args">{view.description}</span>
        <span className="muted small task-meta">{view.meta}</span>
      </summary>
      {view.trace.length ? (
        <ol className="task-trace">
          {view.trace.map((l, k) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: строки трейса только дописываются
            <li key={k}>{l}</li>
          ))}
        </ol>
      ) : null}
      {view.report ? <div className="task-report">{view.report}</div> : null}
    </details>
  );
}

/** Вопрос агента (ask_user, P2-07): варианты кнопками, свой ответ, «пропустить». */
function AskCard({
  item,
  view,
  store,
}: {
  item: Extract<Item, { type: "toolCall" }>;
  view: ThreadView;
  store: HarnessStore;
}) {
  const [text, setText] = useState("");
  const pending = questionFor(view, item.id);
  let args: { question?: string; options?: string[] } = {};
  try {
    args = JSON.parse(item.arguments) as typeof args;
  } catch {
    // аргументы ещё стримятся
  }
  const question = pending?.question ?? args.question ?? "";
  const options = pending?.options ?? args.options ?? [];
  const answer = (a: { answer?: string; skipped?: boolean }) =>
    pending && store.answerQuestion(view.thread.id, pending.requestId, a);
  const answered = item.metadata?.answer;
  return (
    <div className={`question ${pending ? "question-pending" : ""}`}>
      <div className="question-head">❓ Вопрос агента</div>
      <div className="question-text">{question}</div>
      {pending ? (
        <>
          {options.length ? (
            <div className="actions">
              {options.map((o) => (
                <button key={o} type="button" onClick={() => answer({ answer: o })}>
                  {o}
                </button>
              ))}
            </div>
          ) : null}
          <form
            className="question-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) answer({ answer: text.trim() });
            }}
          >
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Свой ответ…"
              aria-label="Ответ агенту"
            />
            <button type="submit" className="primary" disabled={!text.trim()}>
              Ответить
            </button>
            <button type="button" onClick={() => answer({ skipped: true })} title="Агент решит сам">
              Пропустить
            </button>
          </form>
        </>
      ) : (
        <div className="muted small">
          {typeof answered === "string"
            ? `Ответ: ${answered}`
            : item.status === "completed"
              ? "Без ответа — агент решил сам"
              : item.status === "failed"
                ? (item.content ?? "Вопрос снят")
                : "ожидает ответа…"}
        </div>
      )}
    </div>
  );
}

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
      {item.images?.length ? (
        <section className="file-chips" aria-label="Что увидела модель">
          {item.images.map((im, k) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: картинки готового вызова не меняются
            <FileChip key={k} path={im.file} name={`${im.width}×${im.height}`} />
          ))}
        </section>
      ) : null}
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

function ModeSwitch({ mode, busy, store }: { mode: AgentMode; busy: boolean; store: HarnessStore }) {
  const set = async (m: AgentMode) => {
    if (m === mode) return;
    try {
      await store.setMode(m);
    } catch (e) {
      window.alert((e as Error).message);
    }
  };
  const hint = busy ? " Новый режим начнёт действовать со следующего хода." : "";
  return (
    <fieldset className="mode-switch" aria-label="Режим агента">
      <button
        type="button"
        aria-pressed={mode === "build"}
        className={`mode-btn${mode === "build" ? " on" : ""}`}
        onClick={() => void set("build")}
        title={`Обычная работа: агент меняет файлы и запускает команды.${hint}`}
      >
        🔨 Сборка
      </button>
      <button
        type="button"
        aria-pressed={mode === "plan"}
        className={`mode-btn${mode === "plan" ? " on" : ""}`}
        onClick={() => void set("plan")}
        title={`Только изучить и спланировать: без записи файлов, bash — с одобрением.${hint}`}
      >
        📋 План
      </button>
    </fieldset>
  );
}

function Composer({
  busy,
  store,
  disabled,
  mode,
}: {
  busy: boolean;
  store: HarnessStore;
  disabled: boolean;
  mode: AgentMode;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [dropping, setDropping] = useState(false);
  const bridge = window.harness?.files;
  const attach = useCallback((paths: string[]) => {
    setFiles((have) => {
      const r = addFiles(have, paths);
      if (r.error) setTimeout(() => window.alert(r.error));
      return r.files;
    });
  }, []);
  /** Файл с диска — его путь; снимок экрана или картинка из браузера — байты во временный файл. */
  const take = useCallback(
    async (list: File[]) => {
      if (!bridge) return;
      try {
        const paths: string[] = [];
        for (const f of list)
          paths.push(bridge.pathFor(f) || (await bridge.savePasted(f.type, await f.arrayBuffer())));
        attach(paths);
      } catch (e) {
        window.alert(ipcErrorMessage(e));
      }
    },
    [bridge, attach],
  );
  // перетаскивать можно в любое место окна; без отмены событий Chromium открыл бы файл вместо чата
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes("Files"));
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = disabled || !bridge ? "none" : "copy";
      setDropping(!disabled && Boolean(bridge));
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDropping(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(false);
      if (!disabled) void take([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [bridge, disabled, take]);
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const list = [...e.clipboardData.files];
    if (!bridge || !list.length) return;
    // Word и таблицы кладут рядом с текстом ещё и его картинку: тогда нужен текст
    const onDisk = list.some((f) => bridge.pathFor(f));
    if (!onDisk && e.clipboardData.getData("text/plain").trim()) return;
    e.preventDefault();
    void take(list);
  };
  const draft = useSyncExternalStore(store.subscribe, () => store.getSnapshot().draft);
  useEffect(() => {
    if (draft === null) return;
    const d = store.takeDraft();
    if (d === null) return;
    setText(d.text);
    setFiles(d.files);
  }, [draft, store]);
  const send = async (mode: TurnMode) => {
    const t = text.trim();
    if (!t || sending) return;
    setText("");
    setFiles([]);
    setSending(true); // копирование большого файла занимает время: второе сообщение не обгонит первое
    try {
      await store.send(t, mode, files);
    } catch (e) {
      setText((now) => now || t);
      setFiles(files);
      window.alert((e as Error).message);
    } finally {
      setSending(false);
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
      {dropping ? <div className="drop-hint">Отпусти, чтобы вложить файлы</div> : null}
      {files.length ? (
        <section className="file-chips" aria-label="Вложения">
          {files.map((p) => (
            <FileChip key={p} path={p} onRemove={() => setFiles((have) => have.filter((x) => x !== p))} />
          ))}
        </section>
      ) : null}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        onPaste={onPaste}
        placeholder={
          files.length
            ? "Что сделать с файлами?"
            : busy
              ? "Уточнить по ходу (Enter) — агент учтёт на следующем шаге"
              : mode === "plan"
                ? "Что спланировать? Агент изучит код и запишет план, файлы не изменит"
                : "Что сделать? (Enter — отправить, Shift+Enter — новая строка)"
        }
        rows={3}
        disabled={disabled}
        aria-label="Сообщение агенту"
      />
      <div className="composer-actions">
        <ModeSwitch mode={mode} busy={busy} store={store} />
        <div className="composer-buttons">
          {bridge ? (
            <button
              type="button"
              disabled={disabled}
              title="Вложить файлы: документы, картинки, звук, видео. Можно перетащить или вставить из буфера"
              aria-label="Вложить файлы"
              onClick={() => void bridge.pick().then(attach)}
            >
              📎
            </button>
          ) : null}
          {busy ? (
            <>
              <button type="button" onClick={() => void send("steer")} disabled={!text.trim() || sending}>
                Вмешаться
              </button>
              <button type="button" onClick={() => void send("queue")} disabled={!text.trim() || sending}>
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
              disabled={!text.trim() || disabled || sending}
            >
              Отправить
            </button>
          )}
        </div>
      </div>
    </footer>
  );
}
