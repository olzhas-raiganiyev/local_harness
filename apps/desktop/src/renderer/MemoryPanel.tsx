import type { Item, MemoryFileView } from "@harness/protocol";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { HarnessStore } from "./connection.js";
import { fill, logRow, memoryCard, usedChars } from "./memory.js";

type State = Awaited<ReturnType<HarnessStore["memoryState"]>>;

/** «🧠 Запомнил: …» в ленте с кнопкой «Отменить» (P3-07). */
export function MemoryCard({
  item,
  store,
}: {
  item: Extract<Item, { type: "toolCall" }>;
  store: HarnessStore;
}) {
  const card = memoryCard(item);
  const change = card?.change;
  const rev = useSyncExternalStore(store.subscribe, () => store.getSnapshot().memoryRev);
  const [undone, setUndone] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: rev — отменить могли и во вкладке
  useEffect(() => {
    if (change === undefined) return;
    let live = true;
    store.memoryChange(change).then(
      (e) => live && setUndone(e?.undone ?? null),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [store, change, rev]);
  if (!card) return null;
  const undo = async () => {
    try {
      await store.undoMemory(card.change);
      setUndone(true);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className={`memory-card${undone ? " undone" : ""}`}>
      <span className="memory-card-text">
        {card.icon} <strong>{card.title}:</strong> <span className="memory-card-entry">{card.text}</span>
      </span>
      {undone ? (
        <span className="muted small">отменено</span>
      ) : (
        <button type="button" disabled={undone === null} onClick={() => void undo()}>
          Отменить
        </button>
      )}
      {error ? <div className="error small">{error}</div> : null}
    </div>
  );
}

/** Вкладка «Память и навыки»: файлы с правкой, навыки, журнал с откатом. */
export function MemoryPanel({ store, onClose }: { store: HarnessStore; onClose: () => void }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      setState(await store.memoryState());
    } catch (e) {
      setError((e as Error).message);
    }
  }, [store]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    // Esc в поле правки вкладку не закрывает: черновик не теряется
    const onKey = (e: KeyboardEvent) =>
      e.key === "Escape" && !(e.target instanceof HTMLTextAreaElement) && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const act = async (fn: () => Promise<void>): Promise<boolean> => {
    setError("");
    try {
      await fn();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      await load();
    }
  };
  const revert = (id: number) => {
    if (
      window.confirm(
        `Вернуть USER.md и MEMORY.md к состоянию после правки ${id}?\n\nБолее поздние записи памяти пропадут из файлов, но останутся в журнале. Навыки не изменятся.`,
      )
    )
      void act(() => store.revertMemory(id));
  };
  return (
    <aside className="review memory-panel" aria-label="Память и навыки">
      <header className="review-head">
        <strong>Память и навыки</strong>
        <span className="spacer" />
        <button type="button" onClick={() => void act(async () => {})}>
          Обновить
        </button>
        <button type="button" onClick={onClose} aria-label="Закрыть">
          ✕
        </button>
      </header>
      {error ? <div className="error pad">{error}</div> : null}
      {!state ? (
        error ? null : (
          <div className="muted pad">загрузка…</div>
        )
      ) : (
        <div className="memory-body">
          <section>
            <h3>Память</h3>
            {state.memory.enabled ? (
              state.memory.files.map((f) => (
                <MemoryFile
                  key={f.target}
                  file={f}
                  save={(t, b) => act(() => store.saveMemory(f.target, t, b))}
                />
              ))
            ) : (
              <p className="muted">Память выключена в config.json.</p>
            )}
          </section>
          <section>
            <h3>Навыки</h3>
            {state.skills.skills.map((s) => (
              <details key={s.path} className="skill">
                <summary>
                  <strong>{s.name}</strong>
                  {s.source === "user" ? null : (
                    <span className="badge">{s.source === "project" ? "проект" : "встроенный"}</span>
                  )}{" "}
                  <span className="muted">{s.description}</span>
                </summary>
                <div className="muted small path">{s.path}</div>
                <pre className="pre">{s.body}</pre>
              </details>
            ))}
            {!state.skills.enabled ? (
              <p className="muted">Навыки выключены в config.json.</p>
            ) : state.skills.skills.length === 0 ? (
              <p className="muted">Пока нет. Попроси агента: «сохрани этот порядок навыком».</p>
            ) : null}
          </section>
          <section>
            <h3>Журнал</h3>
            {state.log.length === 0 ? <p className="muted">Правок ещё не было.</p> : null}
            <ol className="memory-log">
              {state.log.map(logRow).map((r) => (
                <li key={r.id} className={r.undone ? "undone" : ""}>
                  <div className="memory-log-head">
                    <span>
                      <span className="muted">{r.id}.</span> {r.where}: {r.what}
                    </span>
                    <span className="spacer" />
                    {r.threadId ? (
                      <button
                        type="button"
                        className="link"
                        title="Открыть тред, где это записано"
                        onClick={() => {
                          onClose();
                          void store.open(r.threadId as string);
                        }}
                      >
                        {r.origin}
                      </button>
                    ) : (
                      <span className="muted small">{r.origin}</span>
                    )}
                    {r.undone ? <span className="muted small">отменено</span> : null}
                    {r.canUndo ? (
                      <button type="button" onClick={() => void act(() => store.undoMemory(r.id))}>
                        Отменить
                      </button>
                    ) : null}
                    {r.canRevert ? (
                      <button
                        type="button"
                        title="Память — как сразу после этой правки"
                        onClick={() => revert(r.id)}
                      >
                        Вернуть сюда
                      </button>
                    ) : null}
                  </div>
                  {r.before ? <div className="log-text minus">− {r.before}</div> : null}
                  {r.after ? <div className="log-text plus">+ {r.after}</div> : null}
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
    </aside>
  );
}

function MemoryFile({
  file,
  save,
}: {
  file: MemoryFileView;
  save: (text: string, base: string) => Promise<boolean>;
}) {
  // черновик помнит, с какого текста начат: чужая запись за это время — конфликт, а не потеря
  const [draft, setDraft] = useState<{ text: string; base: string } | null>(null);
  const used = draft ? usedChars(draft.text) : file.used;
  const over = used > file.limit;
  return (
    <div className="memory-file">
      <div className="memory-log-head">
        <strong>{file.title}</strong>
        <span className="muted small">{file.path.split("/").at(-1)}</span>
        <span className="spacer" />
        <span className={`small ${over ? "error" : "muted"}`}>
          {used} / {file.limit}
        </span>
      </div>
      <div className="meter">
        <div className={over ? "over" : ""} style={{ width: `${fill(used, file.limit)}%` }} />
      </div>
      {draft ? (
        <>
          <textarea
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            rows={Math.min(16, draft.text.split("\n").length + 2)}
            aria-label={file.title}
          />
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={over && used >= file.used}
              onClick={() => void save(draft.text, draft.base).then((ok) => ok && setDraft(null))}
            >
              Сохранить
            </button>
            <button type="button" onClick={() => setDraft(null)}>
              Отмена
            </button>
          </div>
        </>
      ) : (
        <>
          <pre className="pre memory-text">{file.text.trim() || "(пусто)"}</pre>
          <button type="button" onClick={() => setDraft({ text: file.text, base: file.text })}>
            Править
          </button>
        </>
      )}
    </div>
  );
}
