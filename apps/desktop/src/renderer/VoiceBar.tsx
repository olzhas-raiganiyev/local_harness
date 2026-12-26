import { useSyncExternalStore } from "react";
import { Icon, Spinner } from "./icons.js";
import { openMic } from "./mic.js";
import { showError, showInfo, showNews } from "./ui.js";
import { LEVELS, recordTime, Voice } from "./voice.js";

const bridge = window.harness?.voice;
/** Диктовка одна на окно; без моста (окно в браузере) её нет. */
export const voice = bridge
  ? new Voice({
      bridge,
      mic: openMic,
      info: showInfo,
      error: (text, need) =>
        need === "permission"
          ? showNews(text, { label: "Открыть настройки", run: () => bridge.settings() })
          : showError(text),
    })
  : null;

/** Запись над кнопками поля: время, громкость и что с ней сделать. */
export function VoiceBar({ voice, draftKey }: { voice: Voice; draftKey: string }) {
  const s = useSyncExternalStore(voice.subscribe, voice.get);
  if (s.step === "idle" || s.key !== draftKey) return null;
  if (s.step === "asking")
    return (
      <section className="voice-bar" aria-label="Запись">
        <span className="voice-text" role="status">
          {s.problem ?? `Запись ${recordTime(s.seconds)}. Вставить текстом или вложить файлом?`}
        </span>
        <div className="voice-end">
          <button type="button" className="chip" title="Удалить запись" onClick={() => voice.drop()}>
            Удалить
          </button>
          <button
            type="button"
            className="btn"
            title="Агент получит саму запись и послушает её"
            onClick={() => void voice.attachFile()}
          >
            Файлом
          </button>
          <button
            type="button"
            className="btn btn-primary"
            title="Распознать и вставить в поле"
            onClick={() => void voice.recognize()}
          >
            {s.problem ? "Ещё раз" : "Текстом"}
          </button>
        </div>
      </section>
    );
  const recording = s.step === "recording";
  return (
    <section className="voice-bar" aria-label="Запись">
      {recording ? <span className="voice-dot" /> : <Spinner />}
      <span className="voice-text" role="status">
        {recording ? "Запись" : s.step === "starting" ? "Включаю микрофон…" : "Распознаю…"}
      </span>
      {recording ? (
        <>
          <span className="voice-time">{recordTime(s.seconds)}</span>
          <svg
            className="voice-levels"
            aria-hidden="true"
            viewBox={`0 0 ${LEVELS * 4} 20`}
            preserveAspectRatio="none"
          >
            {Array.from({ length: LEVELS }, (_, i) => {
              const h = 2 + 18 * (s.levels[s.levels.length - LEVELS + i] ?? 0);
              // biome-ignore lint/suspicious/noArrayIndexKey: полоски стоят на месте, меняется высота
              return <rect key={i} x={i * 4 + 1} y={(20 - h) / 2} width="2" height={h} rx="1" />;
            })}
          </svg>
        </>
      ) : null}
      <div className="voice-end">
        <button type="button" className="chip" title="Отменить — Esc" onClick={() => voice.cancel()}>
          Отмена
        </button>
        {recording ? (
          <button
            type="button"
            className="btn btn-primary"
            title="Закончить — Enter"
            onClick={() => voice.finish()}
          >
            <Icon name="check" size={15} /> Готово
          </button>
        ) : null}
      </div>
    </section>
  );
}
