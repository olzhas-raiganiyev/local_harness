import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DurableEvent, ErrorCode, RpcClient, type Thread } from "@harness/protocol";
import { createToolHost, noSandbox, runCommand, seatbeltSandbox } from "@harness/tools";
import { afterAll, describe, expect, it } from "vitest";
import { call, FakeModel, type Reply, waitUntil } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { openHarness } from "./harness.js";
import { ApprovalBroker, RpcServer } from "./server/rpc-server.js";
import { slug } from "./worktrees.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "harness-wt-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

/** Временный репозиторий с одним коммитом и своим автором (не зависит от глобального конфига). */
function repo(name: string): string {
  const r = join(root, name);
  mkdirSync(join(r, "src"), { recursive: true });
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.name", "Owner Test");
  git(r, "config", "user.email", "owner@example.test");
  writeFileSync(join(r, "README.md"), "# repo\n");
  writeFileSync(join(r, "src/app.py"), "print(1)\n");
  git(r, "add", "-A");
  git(r, "commit", "-q", "-m", "init");
  return r;
}

async function setup(script: (i: number, req: { messages: unknown[] }) => Reply) {
  const h = await openHarness({
    baseUrl: "http://127.0.0.1:9/v1",
    dbPath: ":memory:",
    model: "fake",
    client: new FakeModel((req, i) => script(i, req as never)),
    toolHost: createToolHost({ sandbox: noSandbox, fileWorker: false }),
    instructions: false,
    worktreesDir: join(root, "worktrees"),
  });
  h.runner.start();
  const server = new RpcServer(h, new ApprovalBroker());
  const pair = memoryPair();
  server.connect(pair.server);
  const client = new RpcClient(pair.client, { timeoutMs: 20_000 });
  const events: DurableEvent[] = [];
  client.onNotification("thread/event", (e) => events.push(e));
  const turn = async (thread: Thread, text: string) => {
    const n = events.filter((e) => e.type === "turn/completed" && e.threadId === thread.id).length;
    await client.request("turn/start", { threadId: thread.id, text });
    await waitUntil(
      () => events.filter((e) => e.type === "turn/completed" && e.threadId === thread.id).length > n,
      20_000,
    );
  };
  return { h, client, events, turn };
}

describe("git worktree на тред (P2-09)", () => {
  it("два треда в разных worktree не мешают друг другу и основной папке; удаление чистит worktree", async () => {
    const r = repo("two");
    // каждый тред пишет свой файл в свою папку (путь берём из запроса: cwd — в системном промпте)
    const s = await setup((_i, req) => {
      const sys = JSON.stringify(req.messages[0]);
      const cwd = /Рабочая папка: ([^\\]+)/.exec(sys)?.[1] ?? "";
      const n = (req.messages as unknown[]).length;
      return n <= 2
        ? { toolCalls: [call("write_file", { path: join(cwd, "new.py"), content: `# ${cwd}\n` })] }
        : { text: "ок" };
    });
    const { thread: a } = await s.client.request("thread/start", {
      cwd: join(r, "src"),
      title: "Фича А",
      worktree: true,
    });
    const { thread: b } = await s.client.request("thread/start", { cwd: r, title: "Фича Б", worktree: true });
    expect(a.worktree?.branch).toMatch(/^harness\/ficha-a-[0-9a-f]{6}$/);
    expect(a.worktree?.path).not.toBe(b.worktree?.path);
    expect(a.cwd).toBe(join(a.worktree?.path as string, "src")); // подпапка сохранена
    expect(b.cwd).toBe(b.worktree?.path);

    await s.turn(a, "пиши");
    await s.turn(b, "пиши");
    const fa = join(a.cwd, "new.py"); // A создан из src/ — пишет в <worktree>/src/new.py
    const fb = join(b.cwd, "new.py");
    expect(readFileSync(fa, "utf8")).toContain(a.worktree?.path);
    expect(readFileSync(fb, "utf8")).toContain(b.worktree?.path);
    expect(existsSync(join(r, "src/new.py")) || existsSync(join(r, "new.py"))).toBe(false); // основная папка не тронута
    expect(git(r, "status", "--porcelain")).toBe("");

    const st = await s.client.request("thread/worktree", { threadId: a.id, action: "status" });
    expect(st.status).toEqual({ changed: 1, ahead: 0 });

    // удалить Б: папки и ветки нет, в списке worktree её нет, тред в архиве
    const rm = await s.client.request("thread/worktree", { threadId: b.id, action: "remove" });
    expect(rm.thread).toMatchObject({ archived: true, worktree: { state: "removed" } });
    expect(existsSync(b.worktree?.path as string)).toBe(false);
    expect(git(r, "branch", "--list", b.worktree?.branch as string)).toBe("");
    expect(git(r, "worktree", "list")).not.toContain(b.worktree?.path as string);
    // А при этом жив
    expect(readFileSync(fa, "utf8")).toContain(a.worktree?.path);

    // слить А: коммит от владельца в main, worktree и ветка убраны
    const mg = await s.client.request("thread/worktree", { threadId: a.id, action: "merge" });
    expect(mg.message).toMatch(/Слито в main: коммитов 1/);
    expect(readFileSync(join(r, "src/new.py"), "utf8")).toContain(a.worktree?.path);
    expect(git(r, "log", "-1", "--format=%an|%s")).toBe("Owner Test|Фича А (local_harness)");
    expect(git(r, "log", "-1", "--format=%B")).not.toMatch(/Co-Authored|Generated/i);
    expect(existsSync(a.worktree?.path as string)).toBe(false);
    expect(git(r, "branch", "--list", "harness/*")).toBe("");
    expect(s.events.some((e) => e.type === "thread/worktreeChanged" && e.threadId === a.id)).toBe(true);
    await s.h.close();
  });

  it("слияние: грязная основная папка — отказ; конфликт — отмена, ветка на месте", async () => {
    const r = repo("conflict");
    const s = await setup((_i, req) => {
      const sys = JSON.stringify(req.messages[0]);
      const cwd = /Рабочая папка: ([^\\]+)/.exec(sys)?.[1] ?? "";
      return (req.messages as unknown[]).length <= 2
        ? { toolCalls: [call("write_file", { path: join(cwd, "README.md"), content: "# из ветки\n" })] }
        : { text: "ок" };
    });
    const { thread } = await s.client.request("thread/start", { cwd: r, title: "readme", worktree: true });
    await s.turn(thread, "пиши");

    writeFileSync(join(r, "dirty.txt"), "x");
    await expect(
      s.client.request("thread/worktree", { threadId: thread.id, action: "merge" }),
    ).rejects.toMatchObject({
      code: ErrorCode.InvalidRequest,
      message: expect.stringMatching(/незакоммиченные/),
    });
    rmSync(join(r, "dirty.txt"));

    writeFileSync(join(r, "README.md"), "# из main\n");
    git(r, "commit", "-qam", "main меняет readme");
    await expect(
      s.client.request("thread/worktree", { threadId: thread.id, action: "merge" }),
    ).rejects.toMatchObject({
      message: expect.stringMatching(/Конфликт .*README\.md/),
    });
    expect(git(r, "status", "--porcelain")).toBe(""); // слияние отменено
    expect(readFileSync(join(r, "README.md"), "utf8")).toBe("# из main\n");
    expect(existsSync(thread.worktree?.path as string)).toBe(true);
    expect(s.h.store.getThread(thread.id)?.archived).toBe(false);
    // «оставить»: ветка и папка остаются, тред — в архив
    const keep = await s.client.request("thread/worktree", { threadId: thread.id, action: "keep" });
    expect(keep.thread).toMatchObject({ archived: true, worktree: { state: "kept" } });
    expect(existsSync(thread.worktree?.path as string)).toBe(true);
    await s.h.close();
  });

  it("не git-репозиторий или без коммитов — понятная ошибка", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const empty = join(root, "empty");
    mkdirSync(empty);
    git(empty, "init", "-q");
    const s = await setup(() => ({ text: "ок" }));
    await expect(s.client.request("thread/start", { cwd: plain, worktree: true })).rejects.toMatchObject({
      message: expect.stringMatching(/не в git-репозитории/),
    });
    await expect(s.client.request("thread/start", { cwd: empty, worktree: true })).rejects.toMatchObject({
      message: expect.stringMatching(/нет коммитов/),
    });
    await s.h.close();
  });

  it("имя ветки: транслит и безопасные символы", () => {
    expect(slug("Починить Логин / API!")).toBe("pochinit-login-api");
    expect(slug("   ")).toBe("");
  });

  it.skipIf(process.platform !== "darwin" || !existsSync("/usr/bin/sandbox-exec"))(
    "в песочнице: git status в worktree работает, писать в основной .git нельзя",
    async () => {
      const r = repo("sandbox");
      const s = await setup(() => ({ text: "ок" }));
      const { thread } = await s.client.request("thread/start", { cwd: r, worktree: true });
      const sh = (command: string) =>
        runCommand({ command, cwd: thread.cwd, sandbox: seatbeltSandbox(), timeoutMs: 20_000 });
      const st = await sh("echo x > new.txt && git status --porcelain");
      expect(st.output).toContain("?? new.txt");
      const w = await sh(`touch ${join(r, ".git", "hacked")}`);
      expect(w.output).toMatch(/Operation not permitted/);
      expect(existsSync(join(r, ".git", "hacked"))).toBe(false);
      await s.h.close();
    },
  );
});
