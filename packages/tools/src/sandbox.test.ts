import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCommand } from "./exec.js";
import { HOME_READ_ALLOW, SECRET_DIRS, seatbeltProfile, seatbeltSandbox } from "./sandbox.js";

const mac = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");

describe("seatbeltProfile", () => {
  it("порядок правил: запрет home → разрешения → секреты последними", () => {
    const p = seatbeltProfile("/Users/x/proj", { home: "/Users/x" });
    const iDeny = p.indexOf('(deny file-read* (subpath "/Users") (subpath "/Users/x"))');
    const iMeta = p.indexOf("(allow file-read-metadata");
    const iTools = p.indexOf('(subpath "/Users/x/.nvm")');
    const iWs = p.indexOf('(allow file-read* (subpath "/Users/x/proj"))');
    const iSecrets = p.indexOf('(deny file-read* file-write* (subpath "/Users/x/.ssh")');
    expect([iDeny, iMeta, iTools, iWs, iSecrets].every((i) => i > 0)).toBe(true);
    expect(iDeny < iMeta && iMeta < iTools && iTools < iWs && iWs < iSecrets).toBe(true);
    // в allowlist нет ничего похожего на секреты
    for (const d of HOME_READ_ALLOW)
      expect(SECRET_DIRS.some((s) => d.startsWith(s) || s.startsWith(d))).toBe(false);
    expect(HOME_READ_ALLOW).not.toContain(".npmrc");
    expect(HOME_READ_ALLOW).not.toContain(".docker");
  });

  it("readAllow добавляет пути только для чтения", () => {
    expect(seatbeltProfile("/w", { home: "/Users/x", readAllow: ["/Users/x/datasets"] })).toContain(
      '(subpath "/Users/x/datasets")',
    );
  });
});

describe.runIf(mac)("Seatbelt: чтение домашней папки (BUG-010)", () => {
  let home: string;
  let ws: string;
  const sh = (command: string) =>
    runCommand({ command, cwd: ws, sandbox: seatbeltSandbox({ home }), timeoutMs: 20_000 });

  beforeAll(() => {
    // фальшивый home с секретами и тулчейном; рабочая папка — внутри него, как ~/projects/x
    home = realpathSync(mkdtempSync(join(tmpdir(), "harness-home-")));
    ws = join(home, "projects", "app");
    mkdirSync(ws, { recursive: true });
    mkdirSync(join(home, ".nvm"), { recursive: true });
    mkdirSync(join(home, ".ssh"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".claude.json"), '{"token":"SECRET-1"}');
    writeFileSync(join(home, ".codex", "auth.json"), "SECRET-2");
    writeFileSync(join(home, ".ssh", "id_ed25519"), "SECRET-3");
    writeFileSync(join(home, ".nvm", "tool.sh"), "echo tool-ok");
    writeFileSync(join(home, ".gitconfig"), "[user]\n  name = Test\n");
    writeFileSync(join(home, "projects", "other-secret.txt"), "SECRET-4");
    writeFileSync(join(ws, "main.py"), "print('ws-ok')\n");
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it("секреты и чужие файлы в home не читаются ни напрямую, ни через ../", async () => {
    for (const cmd of [
      `cat ${home}/.claude.json`,
      `cat ${home}/.codex/auth.json`,
      `cat ${home}/.ssh/id_ed25519`,
      "cat ../other-secret.txt",
      `ls ${home}`,
      `grep -r SECRET ${home}`,
    ]) {
      const r = await sh(cmd);
      expect(r.output, cmd).not.toMatch(/SECRET-\d/);
      expect(r.output, cmd).toMatch(/Operation not permitted/);
    }
  });

  it("рабочая папка, тулчейн и .gitconfig читаются; stat в home разрешён", async () => {
    expect((await sh("python3 main.py")).output).toContain("ws-ok");
    expect((await sh(`bash ${home}/.nvm/tool.sh`)).output).toContain("tool-ok");
    expect((await sh(`cat ${home}/.gitconfig`)).output).toContain("name = Test");
    const st = await sh(`stat -f %z ${home}/.claude.json`);
    expect(st.code).toBe(0);
  });
});

describe.runIf(mac)("Seatbelt: настоящий home и инструменты разработки", () => {
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "harness-real-")));
  afterAll(() => rmSync(ws, { recursive: true, force: true }));
  const sh = (command: string) =>
    runCommand({ command, cwd: ws, sandbox: seatbeltSandbox(), timeoutMs: 30_000 });

  it("ls ~ запрещён", async () => {
    expect((await sh("ls ~")).output).toMatch(/Operation not permitted/);
  });

  it("запись в ~ и в чужие временные папки запрещена", async () => {
    const probe = join(homedir(), `harness-probe-${process.pid}.txt`);
    const r = await sh(
      `echo x > ${probe}; echo y > /private/var/folders/harness-probe-${process.pid}; echo z > ok.txt`,
    );
    expect(existsSync(probe)).toBe(false);
    expect(existsSync(`/private/var/folders/harness-probe-${process.pid}`)).toBe(false);
    expect(existsSync(join(ws, "ok.txt"))).toBe(true);
    expect(r.output).toMatch(/Operation not permitted|Permission denied/);
  });

  it("временная папка пользователя доступна (mktemp, python tempfile)", async () => {
    const r = await sh(
      "f=$(mktemp) && echo t > $f && cat $f && python3 -c 'import tempfile; print(tempfile.mkdtemp() != \"\")'",
    );
    expect(r.code).toBe(0);
    expect(r.output).toContain("True");
  });

  it("python3, node, git работают", async () => {
    expect((await sh("python3 -c 'print(6*7)'")).output).toContain("42");
    expect((await sh("node -e 'console.log(6*7)'")).output).toContain("42");
    const g = await sh("git init -q . && echo a > f && git add f && git status --short");
    expect(g.code).toBe(0);
    expect(g.output).toContain("A  f");
  });
});
