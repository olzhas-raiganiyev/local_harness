import { expect, it } from "vitest";
import { addFiles, fileIcon, fileName, isVisual, MAX_FILES, resultFiles, shortPaths } from "./attachments.js";

it("addFiles: без повторов, лишнее — с сообщением", () => {
  expect(addFiles(["/a"], ["/b", "/a"])).toEqual({ files: ["/a", "/b"] });
  const many = Array.from({ length: MAX_FILES + 3 }, (_, i) => `/${i}`);
  const r = addFiles([], many);
  expect(r.files).toEqual(many.slice(0, MAX_FILES));
  expect(r.error).toContain(String(MAX_FILES));
});

it("имя и значок файла", () => {
  expect(fileName("/a/б в.docx")).toBe("б в.docx");
  expect([".PDF", ".docx", ".xlsx", ".pptx", ".heic", ".m4a", ".mov", ".zip"].map(fileIcon)).toEqual([
    "📕",
    "📄",
    "📊",
    "📽",
    "🖼",
    "🎧",
    "🎬",
    "📎",
  ]);
});

it("shortPaths: копия вложения видна по имени, остальной текст цел", () => {
  const dir = "/Users/a b/.harness/attachments/att_0123456789ab";
  expect(shortPaths(`${dir}/Счёт 77.pdf`)).toBe("📎 Счёт 77.pdf");
  expect(shortPaths(`cp '${dir}/a.pdf' out/ && cat "${dir}/b.txt"`)).toBe(
    `cp '📎 a.pdf' out/ && cat "📎 b.txt"`,
  );
  expect(shortPaths("/ws/attachments/a.pdf")).toBe("/ws/attachments/a.pdf");
});

it("isVisual: PDF и картинки смотрят, а не сравнивают построчно (BUG-030)", () => {
  expect(["Итог.pdf", "a/b.PNG", "c.docx"].every(isVisual)).toBe(true);
  expect(["a.py", "README.md", "pdf", "x.svg", "data.csv"].some(isVisual)).toBe(false);
});

it("resultFiles: документы хода с полным путём, без кода и удалённых", () => {
  const f = (path: string, status: "added" | "modified" | "deleted" = "added") => ({
    path,
    status,
    additions: 0,
    deletions: 0,
    binary: true,
  });
  const files = [f("out/cv.docx"), f("a.py"), f("old.pdf", "deleted"), f("b.pdf", "modified")];
  expect(resultFiles(files, "/ws/")).toEqual(["/ws/out/cv.docx", "/ws/b.pdf"]);
});
