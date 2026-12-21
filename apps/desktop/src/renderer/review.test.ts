import { describe, expect, it } from "vitest";
import { initialReview, parseDiff, type ReviewFile, reviewReducer, totals } from "./review.js";

const file = (path: string, extra: Partial<ReviewFile> = {}): ReviewFile => ({
  path,
  status: "modified",
  additions: 1,
  deletions: 1,
  binary: false,
  ...extra,
});

describe("review: разбор diff (P2-06)", () => {
  it("номера строк до и после, ханки, пометка о конце файла", () => {
    const rows = parseDiff(
      "@@ -2,3 +2,3 @@ def f():\n a\n-b\n+B\n+C\n c\n\\ No newline at end of file\n@@ -10 +11 @@\n-x\n",
    );
    expect(rows.map((r) => [r.kind, r.oldNo ?? null, r.newNo ?? null, r.text])).toEqual([
      ["hunk", null, null, "@@ -2,3 +2,3 @@ def f():"],
      ["ctx", 2, 2, "a"],
      ["del", 3, null, "b"],
      ["add", null, 3, "B"],
      ["add", null, 4, "C"],
      ["ctx", 4, 5, "c"],
      ["note", null, null, "No newline at end of file"],
      ["hunk", null, null, "@@ -10 +11 @@"],
      ["del", 10, null, "x"],
    ]);
  });
});

describe("review: состояние панели (P2-06)", () => {
  it("загрузка → выбран первый файл; выбор; откат помечает; перезагрузка сохраняет выбор", () => {
    let s = initialReview("u1");
    expect(s.status).toBe("loading");
    s = reviewReducer(s, {
      type: "loaded",
      latest: true,
      files: [file("a.txt"), file("b.txt", { additions: 3 })],
    });
    expect(s).toMatchObject({ status: "ready", selected: "a.txt", latest: true });
    s = reviewReducer(s, { type: "select", path: "b.txt" });
    expect(s.selected).toBe("b.txt");
    expect(reviewReducer(s, { type: "select", path: "nope" })).toBe(s); // чужой путь не выбирается
    s = reviewReducer(reviewReducer(s, { type: "busy" }), { type: "reverted", paths: ["b.txt"] });
    expect(s).toMatchObject({ busy: false, reverted: ["b.txt"] });
    // после отката панель перезагружается: выбранный файл остаётся, если он ещё в списке
    s = reviewReducer(s, { type: "loaded", latest: true, files: [file("b.txt"), file("c.txt")] });
    expect(s.selected).toBe("b.txt");
    s = reviewReducer(s, { type: "loaded", latest: true, files: [file("c.txt")] });
    expect(s.selected).toBe("c.txt");
    expect(totals([file("a", { additions: 2, deletions: 0 }), file("b")])).toEqual({
      files: 2,
      additions: 3,
      deletions: 1,
    });
    expect(reviewReducer(s, { type: "failed", error: "нет снимка" })).toMatchObject({
      status: "error",
      error: "нет снимка",
    });
  });
});
