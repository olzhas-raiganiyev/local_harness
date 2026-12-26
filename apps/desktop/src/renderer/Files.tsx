import { createContext, useContext, useEffect, useState } from "react";
import { fileName, fileType, fullPath, isVisual } from "./attachments.js";
import type { HarnessStore } from "./connection.js";
import { plural } from "./format.js";
import { Icon, type IconName } from "./icons.js";
import { type ReviewFile, totals } from "./review.js";
import { confirmAction, showError } from "./ui.js";

export function fileIconName(path: string): IconName {
  if (/\.(png|jpe?g|heic|heif|gif|webp|tiff?|bmp|mp4|mov|m4v|mkv|webm|avi)$/i.test(path)) return "image";
  if (/\.(xlsx?|csv)$/i.test(path)) return "sheet";
  if (/\.(tsx?|jsx?|mjs|cjs|py|css|html?|json|ya?ml|toml|sh|go|rs|swift|java|c|h|cpp|sql)$/i.test(path))
    return "code";
  return "doc";
}

/** Миниатюра файла; пока её нет или показать нечего — null. */
function useThumbnail(path: string): string | null {
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setThumb(null);
    // миниатюра текста — белый листок с неразличимыми строками: у него остаётся значок
    if (!isVisual(path)) return;
    window.harness?.files?.thumbnail(path, 160).then(
      (t) => live && setThumb(t),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [path]);
  return thumb;
}

/** Системный просмотр (Quick Look): для файлов, которые вкладкой не показать, и пока чата ещё нет. */
export async function openPreview(path: string): Promise<void> {
  const files = window.harness?.files;
  if (files && !(await files.preview(path)))
    showError(`Не удалось показать «${fileName(path)}»: файла уже нет или такой тип не просматривается.`);
}

/** Как открыть файл: внутри чата — вкладкой рядом (U-04). */
export const OpenFile = createContext<(path: string) => Promise<void>>(openPreview);

/** Файл с миниатюрой (P4-07): нажатие открывает его. */
export function FileChip({
  path,
  name = fileName(path),
  onRemove,
}: {
  path: string;
  name?: string;
  onRemove?: () => void;
}) {
  const thumb = useThumbnail(path);
  const openFile = useContext(OpenFile);
  return (
    <span className="file-chip">
      <button
        type="button"
        className="file-chip-open"
        title={path}
        onClick={() => void openFile(path).catch(showError)}
      >
        {thumb ? <img src={thumb} alt="" /> : <Icon name={fileIconName(path)} />}
        <span className="file-chip-name">{name}</span>
      </button>
      {onRemove ? (
        <button type="button" className="icon-btn" aria-label={`Убрать ${name}`} onClick={onRemove}>
          <Icon name="x" size={13} />
        </button>
      ) : null}
    </span>
  );
}

/** Готовый документ под ответом. */
function FileCard({ path, status }: { path: string; status: ReviewFile["status"] }) {
  const thumb = useThumbnail(path);
  const openFile = useContext(OpenFile);
  return (
    <button
      type="button"
      className="file-card"
      title={path}
      onClick={() => void openFile(path).catch(showError)}
    >
      <span className="file-tile">
        {thumb ? <img src={thumb} alt="" /> : <Icon name={fileIconName(path)} size={18} />}
      </span>
      <span className="file-card-text">
        <span className="file-chip-name">{fileName(path)}</span>
        <span className="muted">
          {fileType(path)} · {status === "added" ? "новый" : "изменён"}
        </span>
      </span>
    </button>
  );
}

const MAX_CARDS = 4;

/** Итог хода: готовые документы карточками, «Изменено 3 файла +45 −4» и откат. */
export function TurnChanges({
  turnId,
  newest,
  cwd,
  busy,
  store,
  onReview,
}: {
  turnId: string;
  newest: boolean;
  cwd: string;
  busy: boolean;
  store: HarnessStore;
  onReview: () => void;
}) {
  const [files, setFiles] = useState<ReviewFile[] | null>(null);
  const [error, setError] = useState(false);
  // сравнение считаем только для последнего хода: в длинном треде их десятки
  // biome-ignore lint/correctness/useExhaustiveDependencies: busy — новый ход мог поменять файлы
  useEffect(() => {
    if (!newest) return;
    let live = true;
    store.review(turnId).then(
      (r) => live && setFiles(r.files),
      () => live && setError(true), // подробности покажет панель изменений
    );
    return () => {
      live = false;
    };
  }, [store, turnId, newest, busy]);
  if (!newest || error)
    return (
      <div className="changes">
        <button type="button" className="text-btn" onClick={onReview}>
          <Icon name="diff" size={15} /> Изменения хода
        </button>
      </div>
    );
  if (!files?.length) return null;
  const sum = totals(files);
  const cards = files
    .filter((f) => f.status !== "deleted" && (isVisual(f.path) || /\.(md|txt|csv|html?|svg)$/i.test(f.path)))
    .slice(0, MAX_CARDS);
  const revert = async () => {
    const ok = await confirmAction({
      title: "Откатить изменения хода?",
      text: `${plural(files.length, "файл вернётся", "файла вернутся", "файлов вернутся")} к состоянию до хода. Переписка сохранится, агент узнает об откате.`,
      ok: "Откатить",
      danger: true,
    });
    if (!ok) return;
    try {
      await store.revert(turnId);
      setFiles((await store.review(turnId)).files);
    } catch (e) {
      showError(e);
    }
  };
  return (
    <div className="changes">
      {cards.length ? (
        <section className="file-cards" aria-label="Файлы хода">
          {cards.map((f) => (
            <FileCard key={f.path} status={f.status} path={fullPath(f.path, cwd)} />
          ))}
        </section>
      ) : null}
      <div className="changes-row">
        <button type="button" className="text-btn strong" onClick={onReview}>
          <Icon name="diff" size={15} /> Изменено {plural(files.length, "файл", "файла", "файлов")}
        </button>
        <PlusMinus additions={sum.additions} deletions={sum.deletions} />
        <button type="button" className="text-btn" disabled={busy} onClick={() => void revert()}>
          <Icon name="undo" size={15} /> Откатить
        </button>
      </div>
    </div>
  );
}

/** +45 −4; нулей не показываем. */
export function PlusMinus({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="plus-minus">
      {additions ? <span className="plus">+{additions}</span> : null}
      {deletions ? <span className="minus">−{deletions}</span> : null}
    </span>
  );
}
