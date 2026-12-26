import { useState } from "react";
import type { HarnessStore, Snapshot } from "./connection.js";
import { type LogStart, LogView } from "./LogView.js";
import { applyTheme, savedTheme, type Theme } from "./theme.js";

export type SettingsTab = "look" | "log";

const TABS: { key: SettingsTab; label: string }[] = [
  { key: "look", label: "Внешний вид" },
  { key: "log", label: "Журнал" },
];

/** Настройки (U-06): шестерёнка внизу слева или ⌘,. Остальные разделы придут с фазой 7. */
export function Settings({
  snap,
  store,
  tab,
  log,
  onTab,
  onOpen,
}: {
  snap: Snapshot;
  store: HarnessStore;
  tab: SettingsTab;
  /** С чем открыть журнал: новый объект — журнал начинается заново. */
  log: LogStart;
  onTab: (t: SettingsTab) => void;
  onOpen: (threadId: string) => void;
}) {
  return (
    <section className="settings" aria-label="Настройки">
      <header className="settings-head">
        <h1>Настройки</h1>
        <div className="segments" role="tablist" aria-label="Разделы настроек">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => onTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>
      {tab === "look" ? <Look /> : <LogView snap={snap} store={store} start={log} onOpen={onOpen} />}
    </section>
  );
}

const THEMES: { key: Theme; label: string }[] = [
  { key: "system", label: "Как в системе" },
  { key: "light", label: "Светлая" },
  { key: "dark", label: "Тёмная" },
];

function Look() {
  const [theme, setTheme] = useState(savedTheme);
  return (
    <div className="settings-body">
      <fieldset className="setting">
        <legend>Тема окна</legend>
        <div className="themes">
          {THEMES.map((t) => (
            <label key={t.key} className="theme">
              <input
                type="radio"
                name="theme"
                checked={theme === t.key}
                onChange={() => {
                  applyTheme(t.key);
                  setTheme(t.key);
                }}
              />
              <span className={`theme-look theme-${t.key}`} aria-hidden="true">
                <i />
                <i />
              </span>
              {t.label}
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
