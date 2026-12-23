import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runCommand } from "./exec.js";
import { noSandbox } from "./sandbox.js";
import { FileWorkerPool } from "./worker/pool.js";

let ws: string;
beforeEach(() => {
  ws = realpathSync(mkdtempSync(join(tmpdir(), "harness-utf8-")));
});
afterEach(() => rmSync(ws, { recursive: true, force: true }));

// буква занимает два байта: граница куска попадает в её середину при одном из двух сдвигов
const shifts = ["", "x"];

it("длинный ответ воркера кириллицей приходит без испорченных букв (BUG-029)", async () => {
  const pool = new FileWorkerPool({ seatbelt: false });
  try {
    for (const shift of shifts) {
      const path = join(ws, "a.txt");
      writeFileSync(path, `${shift}\n${`${"ж".repeat(400)}\n`.repeat(1500)}`);
      const args = { path, offset: 1, limit: 2000 };
      const r = await pool.run(ws, { name: "read_file", args, cwd: ws }, new AbortController().signal);
      expect(r.content.includes("\uFFFD")).toBe(false);
    }
  } finally {
    pool.dispose();
  }
});

it("длинный вывод bash кириллицей — без испорченных букв (BUG-029)", async () => {
  for (const shift of shifts) {
    writeFileSync(join(ws, "a.txt"), shift + "ж".repeat(200_000));
    const r = await runCommand({
      command: "cat a.txt",
      cwd: ws,
      sandbox: noSandbox,
      timeoutMs: 10_000,
    });
    expect(r.output).toBe(shift + "ж".repeat(200_000));
  }
});
