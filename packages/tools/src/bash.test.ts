import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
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
