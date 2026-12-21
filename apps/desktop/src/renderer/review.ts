import type { ClientResult } from "@harness/protocol";

/** Модель review-панели (P2-06): чистые функции, тестируются без DOM. */

export type ReviewFile = ClientResult<"review/turn">["files"][number];

export interface DiffRow {
  kind: "hunk" | "add" | "del" | "ctx" | "note";
  text: string;
  /** Номер строки до хода (для del/ctx). */
  oldNo?: number;
  /** Номер строки после хода (для add/ctx). */
  newNo?: number;
}

/** Unified diff (с первого @@) → строки с номерами «до» и «после». */
export function parseDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  const lines = diff.endsWith("\n") ? diff.slice(0, -1).split("\n") : diff.split("\n");
  for (const line of lines) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      rows.push({ kind: "hunk", text: line });
    } else if (line.startsWith("\\")) {
      rows.push({ kind: "note", text: line.slice(1).trim() }); // «No newline at end of file»
    } else if (line.startsWith("+")) {
      rows.push({ kind: "add", text: line.slice(1), newNo: newNo++ });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", text: line.slice(1), oldNo: oldNo++ });
    } else {
      rows.push({ kind: "ctx", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return rows;
}

export interface ReviewState {
  turnId: string;
  status: "loading" | "ready" | "error";
  error?: string;
  latest: boolean;
  files: ReviewFile[];
  selected: string | null;
  /** Откачено в этой панели (файлы остаются в списке с пометкой). */
  reverted: string[];
  busy: boolean;
}

export type ReviewAction =
  | { type: "loaded"; latest: boolean; files: ReviewFile[] }
  | { type: "failed"; error: string }
  | { type: "select"; path: string }
  | { type: "busy" }
  | { type: "reverted"; paths: string[] };

export function initialReview(turnId: string): ReviewState {
  return { turnId, status: "loading", latest: false, files: [], selected: null, reverted: [], busy: false };
}

export function reviewReducer(s: ReviewState, a: ReviewAction): ReviewState {
  switch (a.type) {
    case "loaded":
      return {
        ...s,
        status: "ready",
        latest: a.latest,
        files: a.files,
        selected: a.files.some((f) => f.path === s.selected) ? s.selected : (a.files[0]?.path ?? null),
        busy: false,
      };
    case "failed":
      return { ...s, status: "error", error: a.error, busy: false };
    case "select":
      return s.files.some((f) => f.path === a.path) ? { ...s, selected: a.path } : s;
    case "busy":
      return { ...s, busy: true };
    case "reverted":
      return { ...s, busy: false, reverted: [...new Set([...s.reverted, ...a.paths])] };
  }
}

/** Итоги для заголовка: файлов, +строк, −строк. */
export function totals(files: ReviewFile[]): { files: number; additions: number; deletions: number } {
  return files.reduce(
    (t, f) => ({
      files: t.files + 1,
      additions: t.additions + f.additions,
      deletions: t.deletions + f.deletions,
    }),
    { files: 0, additions: 0, deletions: 0 },
  );
}

export const STATUS_LABEL: Record<ReviewFile["status"], string> = {
  added: "новый",
  modified: "изменён",
  deleted: "удалён",
  typechange: "тип изменён",
};
