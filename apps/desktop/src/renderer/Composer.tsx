import type { AgentMode, ReasoningEffort, TurnMode } from "@harness/protocol";
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { addFiles } from "./attachments.js";
import type { HarnessStore } from "./connection.js";
import { draftOf, drafts } from "./drafts.js";
import { ipcErrorMessage } from "./errors.js";
import { FileChip } from "./Files.js";
import { EFFORTS, speedText } from "./format.js";
import { Icon } from "./icons.js";
import { Menu, showError, showInfo, useAutoHeight } from "./ui.js";
import { VoiceBar, voice } from "./VoiceBar.js";
import { insertSaid } from "./voice.js";

const noVoice = () => () => {};

export function Composer({
  draftKey,
  busy,
  disabled,
  blocked,
  store,
  placeholder,
  mode,
  onMode,
  web,
  onWeb,
  onSend,
  onStop,
  options,
  thinking,
  speed,
  context,
  tall = false,
}: {
  draftKey: string;
  /** Агент работает: Enter — уточнить по ходу. */
  busy: boolean;
  disabled: boolean;
  /** Почему отправить пока нельзя. */
  blocked?: string | undefined;
  store: HarnessStore;
  placeholder: string;
  mode: AgentMode;
  onMode: (m: AgentMode) => void;
  /** Может ли агент искать и читать сайты. */
  web: boolean;
  onWeb: (on: boolean) => void;
  onSend: (text: string, mode: TurnMode, files: string[]) => Promise<void>;
  onStop?: () => void;
  /** Где работать: отдельным рядом над кнопками «как работать». */
  options?: ReactNode;
  /** Рассуждения модели (D-087); нет — модель не сказала, что умеет. */
  thinking?:
    | { efforts: ReasoningEffort[]; effort: ReasoningEffort; onChange: (e: ReasoningEffort) => void }
    | null
    | undefined;
  /** Токенов в секунду. */
  speed?: number | undefined;
  context?: { used: number; window: number } | undefined;
  tall?: boolean;
}) {
  const [text, setText] = useState(() => draftOf(draftKey).text);
  const [files, setFiles] = useState<string[]>(() => draftOf(draftKey).files);
  const [sending, setSending] = useState(false);
  const [dropping, setDropping] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const bridge = window.harness?.files;
  useEffect(() => {
    drafts.set(draftKey, { text, files });
  }, [draftKey, text, files]);
  useAutoHeight(area, text);
  useEffect(() => {
    if (!disabled) area.current?.focus();
  }, [disabled]);

  const attach = useCallback((paths: string[]) => {
    setFiles((have) => {
      const r = addFiles(have, paths);
      if (r.error) setTimeout(() => showError(r.error));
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
        showError(ipcErrorMessage(e));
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
  // диктовка (U-02): сказанное встаёт туда, где курсор
  const recording = useSyncExternalStore(voice?.subscribe ?? noVoice, () => voice?.step(draftKey) ?? "idle");
  const caret = useRef<number | null>(null);
  useEffect(
    () =>
      voice?.attach(draftKey, {
        text: (said) => {
          const a = area.current;
          if (!a) return;
          const r = insertSaid(a.value, a.selectionStart, a.selectionEnd, said);
          caret.current = r.caret;
          setText(r.text);
        },
        file: (path) => attach([path]),
      }),
    [draftKey, attach],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: курсор ставим, когда новый текст уже в поле
  useLayoutEffect(() => {
    if (caret.current === null) return;
    area.current?.focus();
    area.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [text]);
  useEffect(() => {
    if (recording === "idle" || recording === "asking") return;
    // Esc отменяет запись, где бы ни был фокус; остальным, кто слушает Esc, он уже не нужен
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      voice?.cancel();
    };
    window.addEventListener("keydown", onEsc, true);
    return () => window.removeEventListener("keydown", onEsc, true);
  }, [recording]);
  const dictate = () => {
    area.current?.focus();
    if (recording === "recording") voice?.finish();
    else void voice?.start(draftKey);
  };
  // откат к сообщению возвращает его текст и файлы; экран нового треда чужой черновик не берёт
  const draft = useSyncExternalStore(store.subscribe, () => store.getSnapshot().draft);
  useEffect(() => {
    if (draft === null || draftKey === "new") return;
    const d = store.takeDraft();
    if (d === null) return;
    setText(d.text);
    setFiles(d.files);
  }, [draft, draftKey, store]);

  const ready = Boolean(text.trim()) && !disabled && !blocked && !sending;
  const send = async (how: TurnMode) => {
    const t = text.trim();
    if (!t || disabled || sending) return;
    if (blocked) {
      showInfo(blocked);
      return;
    }
    const sent = files;
    drafts.delete(draftKey);
    setText("");
    setFiles([]);
    setSending(true); // копирование большого файла занимает время: второе сообщение не обгонит первое
    try {
      await onSend(t, how, sent);
      if (busy && how === "steer") showInfo("Передал агенту: учтёт на следующем шаге");
    } catch (e) {
      setText((now) => now || t);
      setFiles(sent);
      showError(e);
    } finally {
      setSending(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (recording === "recording") voice?.finish();
      else void send(busy ? "steer" : "queue");
    }
  };
  return (
    <div className={`composer${tall ? " tall" : ""}`}>
      {dropping ? <div className="drop-hint">Отпусти, чтобы вложить файлы</div> : null}
      {files.length ? (
        <section className="file-chips" aria-label="Вложения">
          {files.map((p) => (
            <FileChip key={p} path={p} onRemove={() => setFiles((have) => have.filter((x) => x !== p))} />
          ))}
        </section>
      ) : null}
      <textarea
        ref={area}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        onPaste={onPaste}
        placeholder={files.length ? "Что сделать с файлами?" : placeholder}
        rows={1}
        disabled={disabled}
        aria-label="Сообщение агенту"
      />
      {voice ? <VoiceBar voice={voice} draftKey={draftKey} /> : null}
      {options ? <div className="composer-row">{options}</div> : null}
      <div className="composer-row">
        {bridge ? (
          <button
            type="button"
            className="icon-btn"
            disabled={disabled}
            title="Вложить файлы: документы, картинки, звук, видео. Можно перетащить или вставить"
            aria-label="Вложить файлы"
            onClick={() => void bridge.pick().then(attach, showError)}
          >
            <Icon name="plus" size={18} />
          </button>
        ) : null}
        {voice ? (
          <button
            type="button"
            className={recording === "recording" ? "icon-btn mic-btn on" : "icon-btn mic-btn"}
            disabled={disabled || (recording !== "idle" && recording !== "recording")}
            title={
              recording === "recording" ? "Закончить запись" : "Надиктовать: речь распознаётся на этом Mac"
            }
            aria-label={recording === "recording" ? "Закончить запись" : "Надиктовать"}
            onClick={dictate}
          >
            <Icon name="mic" size={18} />
          </button>
        ) : null}
        <Menu
          className="chip"
          disabled={disabled}
          title="Режим агента"
          up={!tall}
          items={[
            {
              key: "build",
              label: "Сборка",
              hint: "агент меняет файлы и запускает команды",
              checked: mode === "build",
              onSelect: () => onMode("build"),
            },
            {
              key: "plan",
              label: "План",
              hint: "только изучает и пишет план",
              checked: mode === "plan",
              onSelect: () => onMode("plan"),
            },
          ]}
        >
          {mode === "plan" ? "План" : "Сборка"} <Icon name="down" size={12} />
        </Menu>
        <WebChip on={web} disabled={disabled} onChange={onWeb} />
        <ThinkingChip
          efforts={thinking?.efforts}
          effort={thinking?.effort}
          up={!tall}
          onChange={(e) => thinking?.onChange(e)}
        />
        <div className="composer-end">
          {speed || context ? (
            <span className="stats">
              {speed ? (
                <span
                  className="speed"
                  title="С какой скоростью модель писала последний ответ; пока пишет — примерно"
                >
                  {speedText(speed)}
                </span>
              ) : null}
              {context ? <ContextRing {...context} /> : null}
            </span>
          ) : null}
          {busy && text.trim() ? (
            <button
              type="button"
              className="chip"
              disabled={!ready}
              title="Отправить, когда агент закончит"
              onClick={() => void send("queue")}
            >
              В очередь
            </button>
          ) : null}
          {!busy || text.trim() ? (
            <button
              type="button"
              className="round-btn"
              disabled={!ready}
              title={busy ? "Уточнить по ходу — Enter" : (blocked ?? "Отправить — Enter")}
              aria-label={busy ? "Уточнить по ходу" : "Отправить"}
              onClick={() => void send(busy ? "steer" : "queue")}
            >
              <Icon name="up" size={17} width={1.8} />
            </button>
          ) : null}
          {busy && onStop ? (
            <button
              type="button"
              className="round-btn"
              title="Остановить агента"
              aria-label="Остановить"
              onClick={onStop}
            >
              <Icon name="stop" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** «Интернет»: включённый виден цветом. */
export function WebChip({
  on,
  disabled = false,
  onChange,
}: {
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={on ? "chip web-chip lit" : "chip web-chip"}
      disabled={disabled}
      aria-label="Интернет"
      aria-pressed={on}
      title={
        on
          ? "Агент может искать в интернете, читать сайты и действовать на них. Нажми, чтобы выключить"
          : "Разрешить агенту искать в интернете, читать сайты и действовать на них"
      }
      onClick={() => onChange(!on)}
    >
      <Icon name="globe" size={15} />
      <span className="chip-text">Интернет</span>
    </button>
  );
}

/** Рассуждения модели (D-087). Выбирать не из чего или модель о них не сказала — кнопки нет. */
export function ThinkingChip({
  efforts = [],
  effort,
  up = false,
  onChange,
}: {
  efforts?: ReasoningEffort[] | undefined;
  effort: ReasoningEffort | undefined;
  up?: boolean;
  onChange: (e: ReasoningEffort) => void;
}) {
  if (!effort || efforts.length < 2) return null;
  return (
    <Menu
      className={effort === "none" ? "chip think-chip" : "chip think-chip lit"}
      label={`Рассуждения: ${EFFORTS[effort].label.toLowerCase()}`}
      title="Сколько модель думает перед ответом и каждым действием"
      up={up}
      items={efforts.map((e) => ({
        key: e,
        label: EFFORTS[e].label,
        hint: EFFORTS[e].hint,
        checked: e === effort,
        onSelect: () => onChange(e),
      }))}
    >
      <Icon name="bulb" size={15} />
      <span className="chip-text">{EFFORTS[effort].chip}</span>
      <Icon name="down" size={12} />
    </Menu>
  );
}

/** Сколько контекста занял последний шаг. */
function ContextRing({ used, window }: { used: number; window: number }) {
  const part = Math.min(1, used / window);
  const pct = Math.max(1, Math.round(part * 100));
  const length = 2 * Math.PI * 6;
  const n = (x: number) => x.toLocaleString("ru");
  return (
    <span
      className={`context${pct >= 90 ? " full" : ""}`}
      title={`Контекст: ${n(used)} из ${n(window)} токенов. Когда места станет мало, агент сожмёт начало разговора сам`}
    >
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" strokeWidth="2">
        <circle className="spinner-track" cx="8" cy="8" r="6" />
        <circle
          cx="8"
          cy="8"
          r="6"
          stroke="currentColor"
          strokeLinecap="round"
          strokeDasharray={`${part * length} ${length}`}
          transform="rotate(-90 8 8)"
        />
      </svg>
      {pct} %
    </span>
  );
}
