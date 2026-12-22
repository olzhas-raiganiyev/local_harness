import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCommand } from "./exec.js";
import { createToolHost } from "./host.js";
import { seatbeltSandbox, seatbeltWorkerProfile } from "./sandbox.js";
import { agentTemp, pruneAgentTemp } from "./temp.js";

const mac = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");

describe.runIf(mac)("Seatbelt: временная папка треда (BUG-022)", () => {
  const made: string[] = [];
  const mk = (prefix: string, base = tmpdir()) => {
    const d = realpathSync(mkdtempSync(join(base, prefix)));
    made.push(d);
    return d;
  };
  const ws = mk("harness-ws-");
  const id = `test-${process.pid}-${Date.now()}`;
  const [A, B] = [`${id}-a`, `${id}-b`];
  afterAll(() => {
    for (const k of [A, B, `${id}-link`]) made.push(agentTemp(k).temp, agentTemp(k).cache);
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });
  const sh = (command: string, tempKey = A) =>
    runCommand({ command, cwd: ws, sandbox: seatbeltSandbox(), timeoutMs: 50_000, tempKey });

  it("чужие временные файлы не видны, не читаются и не меняются (T и /tmp)", async () => {
    for (const other of [mk("other-app-"), mk("other-app-", "/tmp")]) {
      const db = join(other, "state.db");
      writeFileSync(db, "FOREIGN");
      const r = await sh(`cat ${db}; ls ${other}; echo x >> ${db}; rm -f ${db}; touch ${other}/new`);
      expect(r.output).not.toMatch(/FOREIGN|^state\.db$/m);
      expect(r.output).toMatch(/Operation not permitted/);
      expect(readFileSync(db, "utf8")).toBe("FOREIGN");
      expect(existsSync(join(other, "new"))).toBe(false);
    }
    const user = await sh("ls $(getconf DARWIN_USER_TEMP_DIR) $(getconf DARWIN_USER_CACHE_DIR)");
    expect(user.output.match(/Operation not permitted/g)).toHaveLength(2);
  });

  it("воркер файловых инструментов тоже не читает чужие временные файлы", () => {
    const f = join(mk("other-app-"), "state.db");
    writeFileSync(f, "FOREIGN");
    writeFileSync(join(ws, "own.txt"), "OWN");
    const profile = seatbeltWorkerProfile(ws, { runtimeRead: [] });
    const cat = (p: string) =>
      spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/cat", p], { encoding: "utf8" });
    expect(cat(f).stdout).toBe("");
    expect(cat(f).stderr).toMatch(/Operation not permitted/);
    expect(cat(join(ws, "own.txt")).stdout).toBe("OWN");
  });

  it("файлы в TMPDIR живут между вызовами треда, другой тред их не читает", async () => {
    const r = await sh("echo KEEP > $TMPDIR/keep.txt; echo $TMPDIR");
    const dir = r.output.trim();
    expect((await sh("cat $TMPDIR/keep.txt")).output).toContain("KEEP");
    const other = await sh(`cat ${dir}/keep.txt; echo mine=$TMPDIR`, B);
    expect(other.output).not.toContain("KEEP");
    expect(other.output).not.toContain(`mine=${dir}`);
  });

  it("инструмент bash берёт временную папку своего треда", async () => {
    const host = createToolHost({ sandbox: seatbeltSandbox() });
    const run = (threadId: string) =>
      host.execute(
        { callId: "1", name: "bash", args: { command: "echo $TMPDIR" } },
        { threadId, turnId: "t", cwd: ws, signal: new AbortController().signal, onOutput: () => {} },
      );
    try {
      expect((await run(A)).content).toContain(agentTemp(A).temp);
      expect((await run(B)).content).toContain(agentTemp(B).temp);
    } finally {
      host.dispose();
    }
  });

  it("mktemp: без шаблона — в папку треда, явный путь — как написано", async () => {
    const r = await sh(
      `mktemp; mktemp -d; mktemp -t foo; mktemp -dt foo; sh -c mktemp; mktemp ./loc.XXXX; mktemp ${ws}/abs.XXXX`,
    );
    const lines = r.output.trim().split("\n");
    expect(lines).toHaveLength(7);
    for (const l of lines.slice(0, 5)) expect(l.startsWith(`${agentTemp(A).temp}/`), l).toBe(true);
    expect(lines[5]).toMatch(/^\.\/loc\./);
    expect(lines[6]?.startsWith(`${ws}/abs.`)).toBe(true);
  });

  it("git, python3, make, xcrun, clang (с модулями) работают без ошибок кэша", async () => {
    writeFileSync(join(ws, "m.m"), "@import Darwin;\nint main(){return 0;}\n");
    const r = await sh(
      "set -e; /usr/bin/git --version; /usr/bin/python3 -V; make --version | head -1; xcrun --find clang; " +
        "clang -fmodules m.m -o m; ./m; echo built",
    );
    expect(r.output).toContain("built");
    expect(r.output).not.toMatch(/not permitted|cache file/);
  }, 60_000);

  it("папка, подменённая ссылкой, создаётся заново и не открывает цель", async () => {
    const target = mk("target-");
    writeFileSync(join(target, "s.txt"), "FOREIGN");
    const key = `${id}-link`;
    const { temp } = agentTemp(key);
    rmSync(temp, { recursive: true });
    symlinkSync(target, temp);
    const r = await sh("cat $TMPDIR/s.txt; echo ok > $TMPDIR/n && echo wrote", key);
    expect(r.output).not.toContain("FOREIGN");
    expect(r.output).toContain("wrote");
    expect(lstatSync(temp).isDirectory()).toBe(true);
    expect(readFileSync(join(target, "s.txt"), "utf8")).toBe("FOREIGN");
  });
});

describe("pruneAgentTemp", () => {
  it("удаляет только старые папки харнесса", () => {
    const base = mkdtempSync(join(tmpdir(), "harness-prune-"));
    try {
      const old = new Date(Date.now() - 10 * 86_400_000);
      for (const [name, stale] of [
        ["harness-bash-0123456789abcdef", true],
        ["harness-bash-fedcba9876543210", false],
        ["harness-bash-notes", true],
        ["other-app", true],
      ] as const) {
        mkdirSync(join(base, name));
        writeFileSync(join(base, name, "f"), "x");
        if (stale) utimesSync(join(base, name), old, old);
      }
      pruneAgentTemp([base]);
      expect(existsSync(join(base, "harness-bash-0123456789abcdef"))).toBe(false);
      expect(existsSync(join(base, "harness-bash-fedcba9876543210"))).toBe(true);
      expect(existsSync(join(base, "harness-bash-notes"))).toBe(true);
      expect(existsSync(join(base, "other-app"))).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
