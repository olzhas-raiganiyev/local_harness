import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { canPreview, PasteStore } from "./files.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-files-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("просмотр: только существующий файл безопасного типа по абсолютному пути", () => {
  for (const f of ["a.PDF", "b.html", "c.svg", "d.webloc", "e"]) writeFileSync(join(dir, f), "x");
  mkdirSync(join(dir, "f.pdf"));
  expect(canPreview(join(dir, "a.PDF"))).toBe(true);
  for (const f of ["b.html", "c.svg", "d.webloc", "e", "f.pdf", "нет.pdf"])
    expect(canPreview(join(dir, f)), f).toBe(false);
  for (const bad of ["a.PDF", 1, null, undefined, {}]) expect(canPreview(bad)).toBe(false);
});

it("вставка из буфера: байты в свой файл, чужие типы — отказ, выход убирает папку", () => {
  const p = new PasteStore(dir);
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  const a = p.save("image/png", bytes);
  const b = p.save("image/png", bytes);
  expect(a).not.toBe(b);
  expect(a.endsWith("Вставка 1.png")).toBe(true);
  expect([...readFileSync(a)]).toEqual([1, 2, 3]);
  for (const type of ["text/html", "../x", "constructor", 5]) expect(() => p.save(type, bytes)).toThrow();
  expect(() => p.save("image/png", "строка")).toThrow();
  p.dispose();
  expect(existsSync(a)).toBe(false);
});

it("запись с микрофона (U-02): только WAV, имя со временем, своя папка", () => {
  const p = new PasteStore(dir);
  const wav = new Uint8Array(Buffer.from("RIFF....WAVEfmt ")).buffer;
  const a = p.saveVoice(wav);
  expect(a).toMatch(/\/Запись \d\d\.\d\d\.wav$/);
  expect(p.saveVoice(wav)).not.toBe(a);
  expect(readFileSync(a, "utf8")).toBe("RIFF....WAVEfmt ");
  for (const bad of ["RIFF....WAVE", null, new ArrayBuffer(0), new Uint8Array([1, 2, 3]).buffer])
    expect(() => p.saveVoice(bad)).toThrow("повреждена");
  p.dispose();
  expect(existsSync(a)).toBe(false);
});
