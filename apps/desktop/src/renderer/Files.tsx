import { useEffect, useState } from "react";
import { fileIcon, fileName, resultFiles } from "./attachments.js";
import type { HarnessStore } from "./connection.js";

/** Файл с миниатюрой (P4-07): нажатие открывает системный Quick Look. */
export function FileChip({
  path,
  name = fileName(path),
  onRemove,
}: {
  path: string;
  name?: string;
  onRemove?: () => void;
}) {
  const [thumb, setThumb] = useState<string | null>(null);
  const files = window.harness?.files;
  useEffect(() => {
    let live = true;
    setThumb(null);
    files?.thumbnail(path, 160).then(
      (t) => live && setThumb(t),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [path, files]);
  const open = async () => {
    if (files && !(await files.preview(path)))
      window.alert(`Не удалось показать «${name}»: файла уже нет или такой тип не просматривается.`);
  };
  return (
    <span className="file-chip">
      <button
        type="button"
        className="file-chip-open"
        title={path}
        disabled={!files}
        onClick={() => void open()}
      >
        {thumb ? <img src={thumb} alt="" /> : <span className="file-chip-icon">{fileIcon(path)}</span>}
        <span className="file-chip-name">{name}</span>
      </button>
      {onRemove ? (
        <button type="button" className="file-chip-x" aria-label={`Убрать ${name}`} onClick={onRemove}>
          ✕
        </button>
      ) : null}
    </span>
  );
}

/** Что ход создал или изменил из документов и картинок: видно сразу, без панели изменений. */
export function TurnFiles({ turnId, cwd, store }: { turnId: string; cwd: string; store: HarnessStore }) {
  const [paths, setPaths] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    store.review(turnId).then(
      (r) => live && setPaths(resultFiles(r.files, cwd)),
      () => {}, // снимков нет — показывать нечего, ошибку покажет панель изменений
    );
    return () => {
      live = false;
    };
  }, [store, turnId, cwd]);
  if (!paths.length) return null;
  return (
    <section className="file-chips" aria-label="Файлы хода">
      {paths.map((p) => (
        <FileChip key={p} path={p} />
      ))}
    </section>
  );
}
