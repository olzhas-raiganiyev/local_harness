import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { captureIo, tempDir } from "./__tests__/fake.js";
import { docsCommand, findUv } from "./docs.js";

let dir: string;
let cleanup: () => void;
beforeEach(() => {
  ({ dir, cleanup } = tempDir("harness-docs-cli-"));
});
afterEach(() => cleanup());

it("uv ищется в PATH, затем в обычных местах", () => {
  const env = { PATH: "/a:/b", HOME: "/h" };
  expect(findUv(env, (p) => p === "/b/uv")).toBe("/b/uv");
  expect(findUv(env, (p) => p === "/h/.local/bin/uv")).toBe("/h/.local/bin/uv");
  expect(findUv(env, () => false)).toBeNull();
});

it("install: только закреплённые версии и своя папка; потом status — установлено", async () => {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "uv"), "");
  const env = { HARNESS_HOME: join(dir, "home"), PATH: bin, HOME: dir };
  const python = join(dir, "home", "python");
  const io = captureIo();
  expect(await docsCommand([], { io, env })).toBe(1);

  const calls: string[][] = [];
  const exec = async (file: string, args: string[], e: Record<string, string | undefined>) => {
    calls.push([file, ...args, e.UV_PROJECT_ENVIRONMENT ?? ""]);
    mkdirSync(join(python, "bin"), { recursive: true });
    writeFileSync(join(python, "bin", "python"), "");
    return 0;
  };
  expect(await docsCommand(["install"], { io, env, exec })).toBe(0);
  expect(calls[0]?.[0]).toBe(join(bin, "uv"));
  expect(calls[0]).toContain("--frozen");
  expect(calls[0]?.at(-1)).toBe(python);
  expect(await docsCommand([], { io, env })).toBe(0);
  expect(readFileSync(join(python, "harness-lock.sha256"), "utf8")).toMatch(/^[0-9a-f]{64}\n$/);

  // сбой uv не выдаём за успех
  expect(await docsCommand(["install"], { io, env, exec: async () => 2 })).toBe(1);
  await expect(docsCommand(["wat"], { io, env })).rejects.toThrow("Неизвестная команда");
});
