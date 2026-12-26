import { type ReactNode, useCallback, useContext, useEffect, useMemo, useReducer } from "react";
import { fileName, fullPath, isVisual, resultFiles } from "./attachments.js";
import type { HarnessStore } from "./connection.js";
import { FileChip, fileIconName, OpenFile, PlusMinus } from "./Files.js";
import { plural } from "./format.js";
import { Icon } from "./icons.js";
import { type DiffRow, initialReview, parseDiff, reviewReducer, STATUS_LABEL, totals } from "./review.js";
import { confirmAction, showError } from "./ui.js";

/** Изменения хода (P2-06) рядом с чатом: файлы, построчное сравнение, откат файла или всего хода. */
export function ReviewPanel({
  turnId,
  cwd,
  busy,
  store,
  tabs,
  onClose,
}: {
  turnId: string;
  cwd: string;
  busy: boolean;
  store: HarnessStore;
  tabs: ReactNode;
  onClose: () => void;
}) {
  const [s, dispatch] = useReducer(reviewReducer, turnId, initialReview);
  const openFile = useContext(OpenFile);
  const load = useCallback(async () => {
    try {
      const r = await store.review(turnId);
      dispatch({ type: "loaded", latest: r.latest, files: r.files });
    } catch (e) {
      dispatch({ type: "failed", error: (e as Error).message });
    }
  }, [store, turnId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: busy — после нового хода сравнение другое
  useEffect(() => {
    void load();
  }, [load, busy]);
  const file = s.files.find((f) => f.path === s.selected);
  const visual = Boolean(file && isVisual(file.path));
  const canShow = file && file.status !== "deleted" && !visual && !file.binary;
  const rows = useMemo(() => (file?.diff && !visual ? parseDiff(file.diff) : []), [file?.diff, visual]);
  const sum = totals(s.files);
  const revert = async (path?: string) => {
    const ok = await confirmAction({
      title: path ? `Откатить «${fileName(path)}»?` : "Откатить все изменения хода?",
      text: `${path ? "Файл вернётся" : plural(s.files.length, "файл вернётся", "файла вернутся", "файлов вернутся")} к состоянию до хода. Переписка сохранится, агент узнает об откате.${s.latest ? "" : " Это не последний ход: более поздние правки этих файлов тоже пропадут."}`,
      ok: "Откатить",
      danger: true,
    });
    if (!ok) return;
    dispatch({ type: "busy" });
    try {
      const r = await store.revert(turnId, path ? [path] : undefined);
      dispatch({ type: "reverted", paths: r.reverted });
      await load();
    } catch (e) {
      dispatch({ type: "failed", error: (e as Error).message });
    }
  };
  return (
    <aside className="review" aria-label="Изменения хода">
      {tabs}
      <header className="review-head">
        <h2>Изменения хода</h2>
        <PlusMinus {...sum} />
        <span className="spacer" />
        <button
          type="button"
          className="text-btn danger"
          disabled={busy || s.busy || s.files.length === 0}
          title={busy ? "Когда агент закончит" : "Все файлы — как до хода"}
          onClick={() => void revert()}
        >
          <Icon name="undo" size={15} /> Откатить всё
        </button>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Закрыть">
          <Icon name="x" />
        </button>
      </header>
      {s.status === "loading" ? <p className="review-note">Сравниваю файлы…</p> : null}
      {s.status === "error" ? <p className="review-note error">{s.error}</p> : null}
      {s.status === "ready" && s.files.length === 0 ? (
        <p className="review-note">
          {s.reverted.length ? "Все изменения хода откачены." : "Файлы такие же, как до хода."}
        </p>
      ) : null}
      {s.files.length ? (
        <div className="review-files">
          {s.files.map((f) => (
            <button
              key={f.path}
              type="button"
              className={f.path === s.selected ? "active" : ""}
              aria-pressed={f.path === s.selected}
              onClick={() => dispatch({ type: "select", path: f.path })}
              title={f.path}
            >
              <Icon name={fileIconName(f.path)} />
              <span className="review-path">{fileName(f.path)}</span>
              <span className="muted">{STATUS_LABEL[f.status]}</span>
              <span className="spacer" />
              {isVisual(f.path) ? null : <PlusMinus additions={f.additions} deletions={f.deletions} />}
            </button>
          ))}
        </div>
      ) : null}
      {file ? (
        <>
          <div className="review-file-head">
            <span className="review-path" title={file.path}>
              {file.path}
            </span>
            {canShow ? (
              <button
                type="button"
                className="text-btn"
                title="Открыть вкладкой рядом с чатом"
                onClick={() => void openFile(fullPath(file.path, cwd)).catch(showError)}
              >
                <Icon name="eye" size={14} /> Открыть
              </button>
            ) : null}
            <button
              type="button"
              className="text-btn"
              disabled={busy || s.busy}
              onClick={() => void revert(file.path)}
            >
              <Icon name="undo" size={14} /> Откатить файл
            </button>
          </div>
          <div className="review-diff">
            {visual || file.binary ? (
              <div className="review-note">
                <p>
                  {visual
                    ? "Документ смотрят целиком, а не построчно:"
                    : "Двоичный файл: построчного сравнения нет."}
                </p>
                {resultFiles([file], cwd).map((p) => (
                  <FileChip key={p} path={p} />
                ))}
              </div>
            ) : rows.length ? (
              <DiffTable rows={rows} />
            ) : (
              <p className="review-note">Текст не изменился.</p>
            )}
            {file.truncated && !visual ? (
              <p className="review-note">Файл большой, показано только начало.</p>
            ) : null}
          </div>
        </>
      ) : null}
    </aside>
  );
}

export function DiffTable({ rows }: { rows: DiffRow[] }) {
  return (
    <table className="diff">
      <tbody>
        {rows.map((r, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: строки diff не переставляются
          <tr key={i} className={r.kind}>
            <td className="no">{r.oldNo ?? ""}</td>
            <td className="no">{r.newNo ?? ""}</td>
            <td className="sign">{r.kind === "add" ? "+" : r.kind === "del" ? "−" : ""}</td>
            <td className="code">{r.kind === "hunk" ? "⋯" : r.text}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
