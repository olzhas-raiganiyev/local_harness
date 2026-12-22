import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const mac = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");

describe.runIf(mac)("воркер: папка запуска хоста закрыта песочницей (BUG-023)", () => {
  it("glob работает, если харнесс запущен из $HOME", () => {
    const ws = realpathSync(mkdtempSync(join(tmpdir(), "harness-cwd-")));
    writeFileSync(join(ws, "a.txt"), "x");
    const host = fileURLToPath(new URL("../dist/index.js", import.meta.url));
    const script = `
      const { FileWorkerPool } = await import(${JSON.stringify(host)});
      const pool = new FileWorkerPool({ seatbelt: true });
      const ws = ${JSON.stringify(ws)};
      const r = await pool.run(ws, { name: "glob", args: { pattern: "**/*.txt" }, cwd: ws }, new AbortController().signal)
        .catch((e) => ({ content: String(e.message) }));
      console.log(r.content);
      pool.dispose();`;
    try {
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: homedir(),
        encoding: "utf8",
        timeout: 20_000,
      });
      expect(r.stdout + r.stderr).toMatch(/a\.txt/);
      expect(r.stdout).not.toMatch(/uv_cwd/);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
