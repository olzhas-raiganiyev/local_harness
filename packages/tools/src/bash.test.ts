import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
import { networkNote } from "./network.js";
import { noSandbox, seatbeltProfile } from "./sandbox.js";

const mac = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");

let ws: Ws;
beforeEach(() => {
  ws = makeWs();
});
afterEach(() => ws.cleanup());

describe("bash", () => {
  it("выполняет в рабочей папке, код выхода и живой вывод", async () => {
    ws.file("in.txt", "hello\n");
    const r = await ws.run("bash", { command: "cat in.txt; echo err >&2; exit 3" });
    expect(r.content).toBe("exit=3\nhello\nerr");
    expect(r.metadata).toMatchObject({ exitCode: 3, timedOut: false });
    expect(ws.output.join("")).toContain("hello");
  });

  it("таймаут убивает всё дерево процессов", async () => {
    const r = await ws.run("bash", { command: "sleep 30 & sleep 30; echo never", timeout_ms: 1000 });
    expect(r.metadata).toMatchObject({ timedOut: true });
    expect(r.content).toMatch(/таймауту 1 с/);
    expect(r.content).not.toContain("never");
  });

  it("прерывание хода останавливает команду", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const started = Date.now();
    const r = await ws.run("bash", { command: "sleep 20" }, { signal: ac.signal }).catch((e: Error) => e);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r).toBeDefined();
  });

  it("noSandbox помечается в metadata", async () => {
    const plain = makeWs({ sandbox: noSandbox });
    try {
      expect((await plain.run("bash", { command: "true" })).metadata).toMatchObject({ sandbox: "none" });
    } finally {
      plain.cleanup();
    }
  });
});

describe.runIf(mac)("bash в Seatbelt (macOS)", () => {
  it("запись в рабочую папку разрешена, вне — нет", async () => {
    const outside = join(homedir(), `harness-sandbox-probe-${process.pid}.txt`);
    const r = await ws.run("bash", { command: `echo ok > inside.txt && echo bad > ${outside}` });
    expect(readFileSync(join(ws.dir, "inside.txt"), "utf8")).toBe("ok\n");
    expect(existsSync(outside)).toBe(false);
    expect(r.metadata).toMatchObject({ sandbox: "seatbelt" });
    expect(r.content).toMatch(/Operation not permitted/);
  });

  it("сеть закрыта", async () => {
    const r = await ws.run("bash", {
      command: "curl -s -m 3 -o /dev/null -w '%{http_code}' https://example.com; echo",
      timeout_ms: 10_000,
    });
    expect(r.content).toMatch(/000/);
  });

  it("секреты в $HOME не читаются", async () => {
    const r = await ws.run("bash", { command: "ls ~/.ssh 2>&1; echo done" });
    expect(r.content).not.toMatch(/id_(rsa|ed25519)/);
  });

  it("профиль экранирует кавычки в пути", () => {
    expect(seatbeltProfile('/tmp/a"b', "/Users/x")).toContain('(subpath "/tmp/a\\"b")');
  });
});

describe("команде нужна сеть (P5-03)", () => {
  const note = (output: string, command = "x", web = false) => networkNote(command, { output }, web);

  it("узнаёт ошибки сети разных программ и молчит об остальных", () => {
    for (const text of [
      "curl: (6) Could not resolve host: a.test",
      "curl: (7) Failed to connect to 127.0.0.1 port 1 after 0 ms: Couldn't connect to server",
      "urllib.error.URLError: <urlopen error [Errno 8] nodename nor servname provided, or not known>",
      "[cause]: Error: getaddrinfo ENOTFOUND a.test",
      "nc: connectx to 1.1.1.1 port 80 (tcp) failed: Operation not permitted",
      "ping: sendto: Operation not permitted",
      "Temporary failure in name resolution",
    ])
      expect(note(text), text).toContain("Сеть для команд закрыта песочницей");
    for (const text of ["ls: nope: No such file", "cp: /etc/x: Operation not permitted", ""])
      expect(note(text), text).toBe("");
    // curl -s об ошибке не пишет, а конвейер прячет и код выхода
    for (const command of [
      "curl -s https://a.test | head -20",
      'cd /tmp && curl -so x.html "https://a.test/?a=1&b=2"; echo done',
      "wget -q https://a.test",
    ])
      expect(note("", command), command).not.toBe("");
    for (const command of ['grep -r "curl https://a.test" .', "curl --version", "python3 x.py"])
      expect(note("", command), command).toBe("");
  });

  it("советует то, что есть: со включённым интернетом — web_fetch, без него — сказать пользователю", () => {
    expect(note("getaddrinfo", "x", true)).toContain("web_fetch");
    expect(note("getaddrinfo")).toContain("скажи об этом пользователю");
    expect(note("getaddrinfo")).not.toContain("web_");
  });
});

it.runIf(mac)("в песочнице подсказка стоит последней строкой вывода", async () => {
  const r = await ws.run("bash", { command: "curl -sS -m 5 https://example.test" });
  expect(r.content).toMatch(/Could not resolve host.*\n\[Сеть для команд закрыта песочницей.*\]$/s);
});
