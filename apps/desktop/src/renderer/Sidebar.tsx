import { APP_NAME, type Thread, type ThreadInfo } from "@harness/protocol";
import { useMemo, useState } from "react";
import type { Page } from "./App.js";
import type { Snapshot } from "./connection.js";
import { duration, folderOf, groupThreads, modelName, shortFolder, threadTitle, when } from "./format.js";
import { Icon, Spinner } from "./icons.js";
import { applyTheme, savedTheme, type Theme } from "./theme.js";
import { Dialog, Menu, useNow } from "./ui.js";

const STATUS: Record<Snapshot["status"], string> = {
  connecting: "подключаюсь…",
  online: "агент на связи",
  reconnecting: "связь потеряна, подключаюсь…",
  error: "ошибка связи",
};

/** Состояние треда справа от названия: ждёт тебя, работает или когда был. */
export function ThreadStatus({
  thread,
  info,
  now,
}: {
  thread: Thread;
  info: ThreadInfo | undefined;
  now: number;
}) {
  if (info?.status === "waiting")
    return (
      <span className="thread-state waiting">
        <span className="dot" /> ждёт
      </span>
    );
  if (info?.status === "running" || info?.status === "queued")
    return (
      <span className="thread-state">
        <Spinner />
        {info.since ? duration(now - Date.parse(info.since)).replace(/ \d+ с$/, "") : "в очереди"}
      </span>
    );
  return <span className="thread-state">{when(thread.updatedAt, new Date(now))}</span>;
}

export function Sidebar({
  snap,
  page,
  onPage,
  onSearch,
  onOpen,
  onHide,
}: {
  snap: Snapshot;
  page: Page;
  onPage: (p: Page) => void;
  onSearch: () => void;
  onOpen: (id: string) => void;
  onHide: () => void;
}) {
  const groups = useMemo(() => groupThreads(snap.threads), [snap.threads]);
  const busy = Object.values(snap.info).some((i) => i.status === "running" || i.status === "queued");
  const now = useNow(true, busy ? 1000 : 60_000);
  const current = snap.threads.find((t) => t.id === snap.currentId) ?? snap.threads[0];
  const [theme, setTheme] = useState(savedTheme);
  const pick = (t: Theme) => {
    applyTheme(t);
    setTheme(t);
  };
  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <button
          type="button"
          className="icon-btn"
          title="Скрыть список тредов — ⌘B"
          aria-label="Скрыть список тредов"
          onClick={onHide}
        >
          <Icon name="panel" />
        </button>
      </div>
      <button
        type="button"
        className={`nav-item strong${page === "new" ? " active" : ""}`}
        onClick={() => onPage("new")}
      >
        <Icon name="plus" width={1.7} />
        <span>Новый тред</span>
        <kbd>⌘N</kbd>
      </button>
      <button type="button" className="nav-item" onClick={onSearch}>
        <Icon name="search" />
        <span>Найти</span>
        <kbd>⌘K</kbd>
      </button>
      <button
        type="button"
        className={`nav-item${page === "memory" ? " active" : ""}`}
        onClick={() => onPage("memory")}
        disabled={snap.status !== "online"}
      >
        <Icon name="book" />
        <span>Память и навыки</span>
      </button>
      <nav className="threads" aria-label="Треды">
        {groups.map((g) => (
          <section key={g.folder} className="thread-group" aria-label={g.name}>
            <h2 title={g.folder}>
              <Icon name="folder" size={14} />
              <span>{g.name}</span>
            </h2>
            {g.threads.map((t) => {
              const active = page === "chat" && t.id === snap.currentId;
              const title = threadTitle(t, snap.info[t.id]);
              return (
                <button
                  type="button"
                  key={t.id}
                  className={`thread${active ? " active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  title={title}
                  onClick={() => onOpen(t.id)}
                >
                  <span className="thread-title">{title}</span>
                  {t.worktree ? <Icon name="branch" size={13} /> : null}
                  <ThreadStatus thread={t} info={snap.info[t.id]} now={now} />
                </button>
              );
            })}
          </section>
        ))}
        {snap.status === "online" && groups.length === 0 ? (
          <p className="threads-empty">Здесь появятся твои треды, сгруппированные по папкам.</p>
        ) : null}
      </nav>
      <div className="sidebar-foot">
        <span className={`dot status-${snap.status}`} />
        <span className="foot-text" title={snap.error ?? current?.model ?? ""}>
          <span>{current ? modelName(current.model) : APP_NAME}</span>
          <span className="muted">{STATUS[snap.status]}</span>
        </span>
        <Menu
          className="icon-btn"
          label="Тема окна"
          title="Тема окна"
          align="right"
          up
          items={(
            [
              ["system", "Как в системе"],
              ["light", "Светлая"],
              ["dark", "Тёмная"],
            ] as const
          ).map(([key, label]) => ({ key, label, checked: theme === key, onSelect: () => pick(key) }))}
        >
          <Icon name="sun" />
        </Menu>
      </div>
    </aside>
  );
}

/** ⌘K: найти тред по названию, первому сообщению или папке. */
export function Search({
  snap,
  onOpen,
  onClose,
}: {
  snap: Snapshot;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const now = useNow(false);
  const found = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return snap.threads
      .filter((t) => {
        const hay = `${t.title} ${snap.info[t.id]?.preview ?? ""} ${folderOf(t)}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 9);
  }, [query, snap.threads, snap.info]);
  const move = (by: number) => found.length && setAt((at + by + found.length) % found.length);
  return (
    <Dialog label="Найти тред" className="search" onClose={onClose}>
      <label className="search-field">
        <Icon name="search" />
        <input
          autoFocus
          value={query}
          placeholder="Название, первое сообщение или папка"
          aria-label="Найти тред"
          onChange={(e) => {
            setQuery(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              move(e.key === "ArrowDown" ? 1 : -1);
            }
            const t = found[at];
            if (e.key === "Enter" && t) {
              e.preventDefault(); // иначе перевод строки достанется полю ввода открытого треда
              onOpen(t.id);
            }
          }}
        />
      </label>
      <div className="search-list">
        {found.map((t, i) => (
          <button
            type="button"
            key={t.id}
            className={i === at ? "active" : ""}
            onMouseMove={() => setAt(i)}
            onClick={() => onOpen(t.id)}
          >
            <span className="thread-title">{threadTitle(t, snap.info[t.id])}</span>
            <span className="muted">{shortFolder(folderOf(t))}</span>
            <ThreadStatus thread={t} info={snap.info[t.id]} now={now} />
          </button>
        ))}
        {found.length ? null : <p className="muted">Ничего не нашлось.</p>}
      </div>
    </Dialog>
  );
}
