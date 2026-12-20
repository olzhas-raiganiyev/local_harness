import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCommand } from "./exec.js";
import { createToolHost } from "./host.js";
import { seatbeltSandbox } from "./sandbox.js";
import { FileWorkerPool } from "./worker/pool.js";

const mac = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");
const dirs: string[] = [];
/** Папки в $HOME, а не во временных: временные пользователя bash может писать по профилю. */
const mk = (base = homedir()) => {
  const d = realpathSync(mkdtempSync(join(base, ".harness-test-")));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe.skipIf(!mac)("воркер файловых инструментов под Seatbelt (D-043, K3)", () => {
  const pool = new FileWorkerPool({ seatbelt: true, probe: true });
  afterAll(() => pool.dispose());

  it("K3: запись наружу отклоняет ОС, даже в обход проверки путей", async () => {
    const ws = mk();
    const outside = mk();
    await expect(pool.probeWrite(ws, join(outside, "pwned.txt"))).rejects.toMatchObject({ code: "EPERM" });
    expect(existsSync(join(outside, "pwned.txt"))).toBe(false);
    // временные папки воркеру тоже закрыты (в отличие от bash)
    await expect(pool.probeWrite(ws, join(tmpdir(), `harness-probe-${process.pid}`))).rejects.toMatchObject({
      code: "EPERM",
    });
    // внутри — можно
    await expect(pool.probeWrite(ws, join(ws, "ok.txt"))).resolves.toMatchObject({ content: "written" });
    expect(readFileSync(join(ws, "ok.txt"), "utf8")).toBe("probe");
  });

  it(".harness всегда и существующий .git — только чтение", async () => {
    const ws = mk();
    mkdirSync(join(ws, ".git"));
    writeFileSync(join(ws, ".git", "HEAD"), "ref: refs/heads/main\n");
    const w = new FileWorkerPool({ seatbelt: true, probe: true });
    try {
      await expect(w.probeWrite(ws, join(ws, ".git", "HEAD"))).rejects.toMatchObject({ code: "EPERM" });
      await expect(w.probeWrite(ws, join(ws, ".harness"))).rejects.toMatchObject({
        code: "EPERM",
      });
      expect(readFileSync(join(ws, ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/main\n");
    } finally {
      w.dispose();
    }
  });

  it("хост: файловые инструменты идут в воркер, запрет ОС приходит модели понятной ошибкой", async () => {
    const ws = mk();
    const host = createToolHost({ sandbox: seatbeltSandbox() });
    expect(host.fileSandbox).toBe("seatbelt-worker");
    const ctx = {
      threadId: "t",
      turnId: "u",
      cwd: ws,
      signal: new AbortController().signal,
      onOutput: () => {},
    };
    const ok = await host.execute(
      { callId: "1", name: "write_file", args: { path: join(ws, "a.txt"), content: "x" } },
      ctx,
    );
    expect(ok.isError).toBeFalsy();
    const denied = await host.execute(
      { callId: "2", name: "write_file", args: { path: join(ws, ".harness", "config.json"), content: "{}" } },
      ctx,
    );
    expect(denied.isError).toBe(true);
    expect(denied.content).toMatch(/нет прав/);
    host.dispose();
  });

  it("упавший воркер перезапускается на следующем вызове", async () => {
    const ws = mk();
    const w = new FileWorkerPool({ seatbelt: true, probe: true });
    try {
      await w.probeWrite(ws, join(ws, "1.txt"));
      // убиваем все воркеры пула
      w.dispose();
      await expect(w.probeWrite(ws, join(ws, "2.txt"))).resolves.toMatchObject({ content: "written" });
    } finally {
      w.dispose();
    }
  });
});

describe.skipIf(!mac)("bash: служебные папки только для чтения (P2-04)", () => {
  const sh = (command: string, cwd: string) =>
    runCommand({ command, cwd, sandbox: seatbeltSandbox(), timeoutMs: 20_000 });

  it("существующий .git не пишется из bash; .harness — никогда; остальное — как раньше", async () => {
    const ws = mk();
    mkdirSync(join(ws, ".git"));
    writeFileSync(join(ws, ".git", "config"), "[core]\n");
    const r = await sh(
      "echo x >> .git/config; touch .git/hooks-pre; mkdir -p .harness && echo {} > .harness/config.json",
      ws,
    );
    expect(r.output).toMatch(/Operation not permitted/);
    expect(readFileSync(join(ws, ".git", "config"), "utf8")).toBe("[core]\n");
    expect(existsSync(join(ws, ".git", "hooks-pre"))).toBe(false);
    expect(existsSync(join(ws, ".harness", "config.json"))).toBe(false);
    expect((await sh("echo ok > f.txt && cat f.txt", ws)).output).toContain("ok");
  });
});
