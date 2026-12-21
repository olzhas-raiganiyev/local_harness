import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shellEnv, type TerminalEvent, TerminalHost } from "./terminal.js";

// Настоящий node-pty: node-pty собран на N-API, поэтому один и тот же бинарник работает и в Node, и в Electron.
const unix = process.platform !== "win32";

function rig(opts: ConstructorParameters<typeof TerminalHost>[1] = {}) {
  const events: Array<{ owner: number; ev: TerminalEvent }> = [];
  const host = new TerminalHost((owner, ev) => events.push({ owner, ev }), {
    shell: "/bin/sh",
    shellArgs: [],
    ...opts,
  });
  const output = (id: string) =>
    events
      .filter((e) => e.ev.type === "data" && e.ev.id === id)
      .map((e) => (e.ev as { data: string }).data)
      .join("");
  const exited = (id: string) => events.find((e) => e.ev.type === "exit" && e.ev.id === id);
  return { host, events, output, exited };
}

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("не дождались");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const dirs: string[] = [];
function tmp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "harness-term-")));
  dirs.push(d);
  return d;
}

let hosts: TerminalHost[] = [];
afterEach(() => {
  for (const h of hosts) h.dispose();
  hosts = [];
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe.runIf(unix)("терминал (P2-10)", () => {
  it("shell стартует в папке треда, ввод и вывод идут через сессию", async () => {
    const r = rig();
    hosts.push(r.host);
    const cwd = tmp();
    const { id } = r.host.open(1, { cwd, cols: 80, rows: 24 });
    r.host.write(1, id, "pwd; echo готово-$((40+2))\r");
    await until(() => r.output(id).includes("готово-42"));
    expect(r.output(id)).toContain(cwd);
    expect(r.events.every((e) => e.owner === 1)).toBe(true);
  });

  it("размер окна доходит до процесса", async () => {
    const r = rig();
    hosts.push(r.host);
    const { id } = r.host.open(1, { cwd: tmp(), cols: 80, rows: 24 });
    r.host.resize(1, id, 132, 40);
    r.host.write(1, id, "stty size\r");
    await until(() => r.output(id).includes("40 132"));
  });

  it("exit приходит событием с кодом, сессия освобождается", async () => {
    const r = rig();
    hosts.push(r.host);
    const { id } = r.host.open(1, { cwd: tmp(), cols: 80, rows: 24 });
    r.host.write(1, id, "exit 3\r");
    await until(() => Boolean(r.exited(id)));
    expect(r.exited(id)?.ev).toMatchObject({ type: "exit", code: 3 });
    expect(r.host.count()).toBe(0);
  });

  it("чужое окно не пишет в сессию и не закрывает её; закрытие окна убивает его shell'ы", async () => {
    const r = rig();
    hosts.push(r.host);
    const cwd = tmp();
    const a = r.host.open(1, { cwd, cols: 80, rows: 24 });
    const b = r.host.open(2, { cwd, cols: 80, rows: 24 });
    r.host.write(2, a.id, "echo чужой\r");
    r.host.close(2, a.id);
    r.host.write(1, a.id, "echo свой\r");
    await until(() => r.output(a.id).includes("свой"));
    expect(r.output(a.id)).not.toContain("чужой");
    r.host.closeOwner(1);
    expect(r.host.count(1)).toBe(0);
    expect(r.host.count(2)).toBe(1);
    r.host.close(2, b.id);
    expect(r.host.count()).toBe(0);
  });

  it("плохая папка и лимит сессий — понятная ошибка", () => {
    const r = rig({ maxSessions: 1 });
    hosts.push(r.host);
    expect(() => r.host.open(1, { cwd: "relative/dir", cols: 80, rows: 24 })).toThrow(/абсолютный/);
    expect(() => r.host.open(1, { cwd: join(tmp(), "нет"), cols: 80, rows: 24 })).toThrow(/Папки нет/);
    r.host.open(1, { cwd: tmp(), cols: 80, rows: 24 });
    expect(() => r.host.open(1, { cwd: tmp(), cols: 80, rows: 24 })).toThrow(/Не больше 1/);
  });

  it("поток вывода склеивается в крупные сообщения", async () => {
    const r = rig();
    hosts.push(r.host);
    const { id } = r.host.open(1, { cwd: tmp(), cols: 80, rows: 24 });
    r.host.write(1, id, "i=0; while [ $i -lt 2000 ]; do echo line$i; i=$((i+1)); done; echo КОНЕЦ\r");
    await until(() => r.output(id).includes("КОНЕЦ\r\n"));
    const chunks = r.events.filter((e) => e.ev.type === "data").length;
    expect(chunks).toBeLessThan(200);
  });
});

describe("окружение shell", () => {
  it("служебные переменные Electron не утекают, TERM и LANG выставлены", () => {
    const env = shellEnv({
      PATH: "/usr/bin",
      ELECTRON_RUN_AS_NODE: "1",
      VITE_DEV_SERVER_URL: "http://x",
      NODE_OPTIONS: "--inspect",
      HOME: "/h",
    });
    expect(env).toMatchObject({ PATH: "/usr/bin", HOME: "/h", TERM: "xterm-256color", LANG: "en_US.UTF-8" });
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(env.VITE_DEV_SERVER_URL).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(shellEnv({ LANG: "ru_RU.UTF-8" }).LANG).toBe("ru_RU.UTF-8");
  });
});
