import type { AgentMode, ReasoningEffort } from "@harness/protocol";
import { useMemo, useRef, useState } from "react";
import { Composer } from "./Composer.js";
import type { HarnessStore, Snapshot } from "./connection.js";
import { baseName, groupThreads, shortFolder, threadTitle } from "./format.js";
import { Icon } from "./icons.js";
import { ThreadStatus } from "./Sidebar.js";
import { Dialog, Menu, showError, useNow } from "./ui.js";

const FOLDER_KEY = "harness.folder";
const EFFORT_KEY = "harness.effort";

/** Новый тред: папка, где работать, и задача. Тред создаётся вместе с первым сообщением. */
export function Start({
  snap,
  store,
  onOpen,
  onStarted,
}: {
  snap: Snapshot;
  store: HarnessStore;
  onOpen: (id: string) => void;
  onStarted: () => void;
}) {
  const recent = useMemo(() => groupThreads(snap.threads).map((g) => g.folder), [snap.threads]);
  const [chosen, setChosen] = useState(() => localStorage.getItem(FOLDER_KEY));
  const [worktree, setWorktree] = useState(false);
  const [mode, setMode] = useState<AgentMode>("build");
  const [web, setWeb] = useState(false);
  const [wanted, setWanted] = useState(() => localStorage.getItem(EFFORT_KEY));
  // запомненный режим мог остаться от другой модели
  const effort: ReasoningEffort | undefined = snap.model?.efforts.find((e) => e === wanted);
  const now = useNow(true, 1000);
  const cwd = chosen ?? recent[0] ?? null;
  const pick = (folder: string) => {
    localStorage.setItem(FOLDER_KEY, folder);
    setChosen(folder);
  };
  return (
    <section className="start">
      <div className="start-body">
        <h1>{cwd ? `Что сделаем в папке «${baseName(cwd)}»?` : "С какой папкой поработаем?"}</h1>
        <Composer
          draftKey="new"
          tall
          busy={false}
          disabled={snap.status !== "online"}
          blocked={cwd ? undefined : "Сначала выбери папку"}
          store={store}
          placeholder={
            mode === "plan" ? "Что спланировать? Файлы агент не изменит" : "Опиши задачу или перетащи файлы"
          }
          mode={mode}
          onMode={setMode}
          web={web}
          onWeb={setWeb}
          thinking={
            snap.model && {
              efforts: snap.model.efforts,
              effort: effort ?? snap.model.effort,
              onChange: (e) => {
                localStorage.setItem(EFFORT_KEY, e);
                setWanted(e);
              },
            }
          }
          onSend={async (text, _mode, files) => {
            if (!cwd) return;
            const was = store.getSnapshot().currentId;
            try {
              await store.startThread({ cwd, text, files, worktree, mode, web, effort });
            } catch (e) {
              if (store.getSnapshot().currentId === was) throw e; // треда нет: текст остаётся здесь
              showError(e);
            }
            onStarted();
          }}
          options={
            <>
              <FolderMenu cwd={cwd} recent={recent} onPick={pick} />
              <Menu
                className="chip"
                title="Где агент меняет файлы"
                items={[
                  {
                    key: "folder",
                    label: "Прямо в папке",
                    hint: "изменения видны сразу, их можно откатить",
                    checked: !worktree,
                    onSelect: () => setWorktree(false),
                  },
                  {
                    key: "branch",
                    label: "В отдельной ветке",
                    hint: "для git-проектов: папка не изменится, пока не сольёшь",
                    checked: worktree,
                    onSelect: () => setWorktree(true),
                  },
                ]}
              >
                <Icon name="branch" size={15} />
                <span className="chip-text">{worktree ? "В отдельной ветке" : "Прямо в папке"}</span>
                <Icon name="down" size={12} />
              </Menu>
            </>
          }
        />
        {snap.threads.length ? (
          <div className="continue">
            <h2>Продолжить</h2>
            {snap.threads.slice(0, 3).map((t) => (
              <button type="button" key={t.id} onClick={() => onOpen(t.id)}>
                <span className="thread-title">{threadTitle(t, snap.info[t.id])}</span>
                <span className="muted">{groupThreads([t])[0]?.name}</span>
                <ThreadStatus thread={t} info={snap.info[t.id]} now={now} />
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** Папка, где работать: недавние и выбор любой другой. */
export function FolderMenu({
  cwd,
  recent,
  onPick,
}: {
  cwd: string | null;
  recent: string[];
  onPick: (folder: string) => void;
}) {
  const [typing, setTyping] = useState(false);
  const path = useRef<HTMLInputElement>(null);
  const take = (folder: string | null | undefined) => {
    setTyping(false);
    if (folder) onPick(folder);
  };
  // в приложении — системный выбор папки; в браузере (проверка окна) — поле для пути
  const choose = () => (window.harness ? window.harness.pickFolder().then(take, showError) : setTyping(true));
  const folders = [...new Set([...(cwd ? [cwd] : []), ...recent])].slice(0, 6);
  return (
    <>
      <Menu
        className={cwd ? "chip on" : "chip"}
        title={cwd ?? "Папка, где будет работать агент"}
        items={[
          ...folders.map((f) => ({
            key: f,
            label: baseName(f),
            hint: shortFolder(f),
            checked: f === cwd,
            onSelect: () => take(f),
          })),
          { key: "+", label: "Выбрать другую папку…", onSelect: () => void choose() },
        ]}
      >
        <Icon name="folder" size={15} />
        <span className="chip-text">{cwd ? baseName(cwd) : "Выбрать папку"}</span>
        <Icon name="down" size={12} />
      </Menu>
      {typing ? (
        <Dialog label="Папка" onClose={() => setTyping(false)}>
          <div className="path-form">
            <input ref={path} autoFocus placeholder="/полный/путь/к/папке" aria-label="Папка" />
            <button type="button" className="btn" onClick={() => take(path.current?.value.trim())}>
              Выбрать
            </button>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
