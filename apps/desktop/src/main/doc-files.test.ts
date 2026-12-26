import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  byteRange,
  canOpenOutside,
  docKind,
  docPath,
  findDoc,
  findResource,
  readText,
  serveFile,
} from "./doc-files.js";

let dir: string;
let chat: string;
const put = (path: string, text: string | Uint8Array = "x") => {
  writeFileSync(join(dir, path), text);
  return join(dir, path);
};
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-doc-")));
  chat = join(dir, "чат");
  mkdirSync(join(chat, ".git"), { recursive: true });
  mkdirSync(join(chat, "сайт"));
  mkdirSync(join(dir, "вложения"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("чем показываем файл; Office и программы — не здесь", () => {
  expect(["a.PDF", "b.htm", "c.heic", "d.md", "e.ts", "f.m4a", "g.mov"].map(docKind)).toEqual([
    "pdf",
    "html",
    "image",
    "markdown",
    "text",
    "audio",
    "video",
  ]);
  for (const f of ["a.xlsx", "b.docx", "c.app", "d.command", "e.webloc", "f"])
    expect(docKind(f), f).toBeUndefined();
  // «открыть в программе» сценарий бы запустило
  expect(["a.sh", "b.py", "c.js", "d.command"].map(canOpenOutside)).toEqual([false, false, false, false]);
  expect(["a.pdf", "b.html", "c.txt"].map(canOpenOutside)).toEqual([true, true, true]);
});

it("открыть можно из папки чата, из папок приложения и то, что человек выбрал сам", async () => {
  const allowed = { folder: chat, own: [join(dir, "вложения")], picked: new Set([put("выбран.pdf")]) };
  expect(await findDoc(put("чат/a.pdf"), allowed)).toEqual({
    file: join(chat, "a.pdf"),
    root: chat,
    alone: false,
  });
  expect(await findDoc(put("вложения/b.pdf"), allowed)).toMatchObject({ alone: true });
  expect(await findDoc(join(dir, "выбран.pdf"), allowed)).toMatchObject({ alone: true });
  const other = put("чужой.pdf");
  symlinkSync(other, join(chat, "ссылка.pdf"));
  mkdirSync(join(dir, "чат-2"));
  put("чат-2/c.pdf");
  for (const p of [
    other,
    join(chat, "../чужой.pdf"),
    join(chat, "ссылка.pdf"),
    join(dir, "чат-2/c.pdf"),
    "a.pdf",
    5,
  ])
    expect(await findDoc(p, allowed), String(p)).toBeNull();
  expect(await findDoc(join(chat, "a.pdf"), { ...allowed, folder: undefined })).toBeNull();
});

it("странице отдаём соседей по папке, кроме скрытых; документу без папки — только его самого", async () => {
  const file = put("чат/сайт/a b.html");
  const near = put("чат/вид.css");
  put("чат/.env");
  put("чат/.git/config");
  symlinkSync(join(chat, ".env"), join(chat, "ключи.txt"));
  const place = { file, root: chat, alone: false };
  expect(decodeURIComponent(docPath(place))).toBe("/сайт/a b.html");
  expect(await findResource(place, docPath(place))).toBe(file);
  expect(await findResource(place, "/%D0%B2%D0%B8%D0%B4.css")).toBe(near);
  for (const p of ["/.env", "/.git/config", "/ключи.txt", "/../чужое", "/%2e%2e/x", "/%", "/сайт", "/%00"])
    expect(await findResource(place, p), p).toBeNull();
  expect(await findResource({ ...place, alone: true }, "/вид.css")).toBeNull();
  expect(await findResource({ ...place, alone: true }, docPath(place))).toBe(file);
});

it("перемотка: начало, середина, хвост и части, которых нет", async () => {
  expect(byteRange("bytes=0-", 10)).toEqual({ start: 0, end: 9 });
  expect(byteRange("bytes=2-4", 10)).toEqual({ start: 2, end: 4 });
  expect(byteRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
  expect(byteRange("bytes=5-99", 10)).toEqual({ start: 5, end: 9 });
  expect([byteRange("bytes=10-", 10), byteRange("bytes=0-", 0)]).toEqual(["bad", "bad"]);
  expect([byteRange(null, 10), byteRange("bytes=-", 10), byteRange("строки=1-2", 10)]).toEqual([
    null,
    null,
    null,
  ]);
  const file = put("a.mp4", "0123456789");
  const part = await serveFile(file, "bytes=2-4");
  expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([
    206,
    "bytes 2-4/10",
    "234",
  ]);
  expect((await serveFile(file, "bytes=50-")).status).toBe(416);
  expect(await (await serveFile(put("пусто.txt", ""), null)).text()).toBe("");
});

it("текст: UTF-8, старая русская кодировка, обрезка, двоичный файл", async () => {
  expect(await readText(put("a.txt", "Привет"))).toEqual({ text: "Привет", cut: false });
  // 5 байт — две с половиной буквы
  expect(await readText(put("b.txt", "Привет"), 5)).toEqual({ text: "Пр", cut: true });
  const cp1251 = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
  expect(await readText(put("c.txt", cp1251))).toEqual({ text: "Привет", cut: false });
  expect(await readText(put("d.txt", new Uint8Array([65, 0, 66])))).toBeNull();
  expect(await readText(put("e.txt", ""))).toEqual({ text: "", cut: false });
});
