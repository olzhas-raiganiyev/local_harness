import { type KeyboardEvent, useRef, useState } from "react";
import type { HarnessStore } from "./connection.js";
import { FileChip } from "./Files.js";
import { Icon } from "./icons.js";
import { filesTouchedAfter, type ItemView } from "./state.js";
import { confirmAction, copyText, showError, useAutoHeight } from "./ui.js";

/** Сообщение человека и кнопки, которые появляются под ним при наведении. */
export function UserMessage({
  iv,
  busy,
  archived,
  store,
}: {
  iv: ItemView;
  busy: boolean;
  /** Писать в тред уже нельзя: изменённое сообщение некуда отправить. */
  archived: boolean;
  store: HarnessStore;
}) {
  const [editing, setEditing] = useState(false);
  const i = iv.item;
  if (i.type !== "userMessage") return null;
  const rewind = async () => {
    const ok = await confirmAction({
      title: "Вернуться к этому сообщению?",
      text: "Файлы станут такими, как были до него. Само сообщение и всё после него уйдут из переписки, а текст вернётся в поле ввода.",
      ok: "Вернуться",
      danger: true,
    });
    if (!ok) return;
    try {
      const warning = await store.rewind(i.id);
      if (warning) showError(warning);
    } catch (e) {
      showError(e);
    }
  };
  return (
    <div className="user">
      {i.attachments?.length ? (
        <div className="file-chips">
          {i.attachments.map((p) => (
            <FileChip key={p} path={p} />
          ))}
        </div>
      ) : null}
      {editing ? (
        <EditMessage id={i.id} was={i.text} busy={busy} store={store} onClose={() => setEditing(false)} />
      ) : (
        <>
          <div className="bubble">{i.text}</div>
          <div className="user-actions">
            <button
              type="button"
              className="text-btn"
              title="Скопировать текст сообщения"
              onClick={() => copyText(i.text)}
            >
              <Icon name="copy" size={14} />
              <span>Скопировать</span>
            </button>
            <button
              type="button"
              className="text-btn"
              disabled={busy || archived}
              title="Поправить текст и отправить заново"
              onClick={() => setEditing(true)}
            >
              <Icon name="edit" size={14} />
              <span>Изменить</span>
            </button>
            <button
              type="button"
              className="text-btn"
              disabled={busy}
              title="Файлы и переписка — как до этого сообщения"
              onClick={() => void rewind()}
            >
              <Icon name="undo" size={14} />
              <span>Вернуться сюда</span>
            </button>
            <button
              type="button"
              className="text-btn"
              disabled={busy}
              title="Новый тред с перепиской до этого сообщения"
              onClick={() => void store.fork(i.id).catch(showError)}
            >
              <Icon name="branch" size={14} />
              <span>Новый тред отсюда</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Правка на месте сообщения: Enter — отправить, Shift+Enter — новая строка, Esc — отмена. */
function EditMessage({
  id,
  was,
  busy,
  store,
  onClose,
}: {
  id: string;
  was: string;
  busy: boolean;
  store: HarnessStore;
  onClose: () => void;
}) {
  const [text, setText] = useState(was);
  const [files, setFiles] = useState(false);
  const [sending, setSending] = useState(false);
  const [touched] = useState(() => {
    const { views, currentId } = store.getSnapshot();
    const view = currentId ? views[currentId] : undefined;
    return Boolean(view && filesTouchedAfter(view, id));
  });
  const area = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(area, text);
  const ready = Boolean(text.trim()) && !busy && !sending;
  const send = async () => {
    if (!ready) return;
    setSending(true);
    try {
      const warning = await store.resend(id, text.trim(), files);
      if (warning) showError(warning);
    } catch (e) {
      showError(e);
      setSending(false);
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Enter" && !e.shiftKey && e.target === area.current) {
      e.preventDefault();
      void send();
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc закрывает правку из любого её поля
    <div className="edit-message" onKeyDown={onKey}>
      <textarea
        ref={area}
        // biome-ignore lint/a11y/noAutofocus: правку открыли, чтобы сразу печатать
        autoFocus
        value={text}
        rows={1}
        disabled={sending}
        aria-label="Изменить сообщение"
        onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        onChange={(e) => setText(e.target.value)}
      />
      <p className="muted">Ответ на это сообщение и всё, что было дальше, уйдут из переписки.</p>
      {touched ? (
        <label className="edit-files">
          <input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} />
          Вернуть файлы в папке, как были до сообщения
        </label>
      ) : null}
      <div className="edit-buttons">
        <button type="button" className="btn" disabled={sending} onClick={onClose}>
          Отмена
        </button>
        <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => void send()}>
          Отправить
        </button>
      </div>
    </div>
  );
}
