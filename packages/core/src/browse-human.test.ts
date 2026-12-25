import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalDecision, Item } from "@harness/protocol";
import { createToolHost, noSandbox, type PermissionRule } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import { type FakeElement, FakeSite } from "./__tests__/fake-site.js";
import { call, FakeModel, type Reply } from "./__tests__/fakes.js";
import { Runner } from "./runner.js";
import { SessionStore } from "./store/store.js";
import { BROWSER } from "./web.js";

const dirs: string[] = [];
const tmp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "harness-human-")));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SHOP = "http://shop.test/";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Сайт, который помнит, какие вкладки открыты и куда заходил агент. */
class Site extends FakeSite {
  readonly tabs = new Set<string>();
  readonly visits: string[] = [];
  override async open(tab: string) {
    this.tabs.add(tab);
    await super.open(tab);
  }
  override async close(tab?: string) {
    if (tab) this.tabs.delete(tab);
  }
  override go(url: string) {
    this.visits.push(url);
    super.go(url);
  }
  human(on: boolean) {
    this.emit("Host.control", { human: on });
  }
}

const act = (...calls: Record<string, unknown>[]): Reply => ({
  toolCalls: calls.map((a) => call(BROWSER, a)),
});
const open = { action: "open", url: SHOP };
const click = (ref: number) => ({ action: "click", ref });

function setup(
  site: Site,
  script: Reply[],
  o: { answer?: () => ApprovalDecision; rules?: PermissionRule[]; keepMs?: number } = {},
) {
  const store = new SessionStore({ path: ":memory:" });
  let i = 0;
  let asked = 0;
  const [home, cwd] = [tmp(), tmp()];
  const runner = new Runner({
    store,
    model: new FakeModel(() => script[i++] ?? { text: "ок" }),
    tools: createToolHost({ sandbox: noSandbox, fileWorker: false, permissionHome: home }),
    systemPrompt: "SYS",
    web: {
      browser: site,
      rules: () => o.rules ?? [],
      images: { dir: tmp() },
      times: { changeMs: 100, quietMs: 10 },
      ...(o.keepMs === undefined ? {} : { keepMs: o.keepMs }),
    },
    requestApproval: async () => {
      asked++;
      return o.answer?.() ?? "accept";
    },
  });
  runner.start();
  const chat = () => store.createThread({ cwd, model: "fake", web: true }).id;
  const last = (id: string) =>
    store
      .history(id)
      .map((h) => h.item)
      .filter((x): x is Extract<Item, { type: "toolCall" }> => x.type === "toolCall")
      .at(-1);
  const turn = async (id: string, text = SHOP) => {
    runner.submit(id, { text });
    await runner.idle();
    return last(id);
  };
  return { runner, chat, turn, last, asked: () => asked };
}

const shop = (...elements: FakeElement[]) =>
  new Site({ [SHOP]: elements, "http://shop.test/cabinet": [{ name: "Выйти из кабинета" }] });

describe("страница после хода (P5-06)", () => {
  it("остаётся: следующий ход продолжает с того же места; без интернета в чате закрывается", async () => {
    const site = shop({ name: "Вкладка" });
    const s = setup(site, [act(open, click(1)), {}, act(click(1)), {}]);
    const id = s.chat();
    await s.turn(id);
    expect(site.tabs.size).toBe(1);
    expect((await s.turn(id, "ещё"))?.status).toBe("completed");
    expect(site.visits).toEqual([SHOP]);
    expect(site.log).toEqual(["нажато Вкладка", "нажато Вкладка"]);
    await s.runner.closePages(id);
    expect(site.tabs.size).toBe(0);
  });

  it("ждут не больше двух: закрывается та, что ждёт дольше всех", async () => {
    const site = shop({ name: "Вкладка" });
    const s = setup(site, [act(open), {}, act(open), {}, act(open), {}]);
    const first: string[] = [];
    for (const id of [s.chat(), s.chat(), s.chat()]) {
      await s.turn(id);
      first.push([...site.tabs].at(-1) as string);
    }
    expect([...site.tabs]).toEqual(first.slice(1));
  });

  it("через время закрывается сама, но не пока ею управляет человек", async () => {
    const site = shop({ name: "Вкладка" });
    const s = setup(site, [act(open), {}], { keepMs: 40 });
    await s.turn(s.chat());
    site.human(true);
    await wait(120);
    expect(site.tabs.size).toBe(1);
    site.human(false);
    await wait(120);
    expect(site.tabs.size).toBe(0);
  });
});

describe("управляет человек (P5-06)", () => {
  it("агент ждёт, потом видит новую страницу, а задуманное до неё не выполняет", async () => {
    const site = shop({ name: "Войти" });
    const s = setup(site, [act(open), {}, act(click(1)), {}]);
    const id = s.chat();
    await s.turn(id);
    site.human(true);
    s.runner.submit(id, { text: "готово" });
    await wait(80);
    expect(s.last(id)?.status).toBe("pending");
    site.go("http://shop.test/cabinet");
    site.human(false);
    await s.runner.idle();
    const after = s.last(id);
    expect(after?.content).toContain("На этой странице работал пользователь");
    expect(after?.content).toContain("Твоё действие не выполнено");
    expect(after?.content).toContain("Выйти из кабинета");
    expect(after?.status).toBe("completed");
    expect(site.log).toEqual([]);
    expect(s.asked()).toBe(0);
  });

  it("open того же адреса не стирает то, что человек сделал", async () => {
    const site = shop({ name: "Имя", kind: "field" });
    const s = setup(site, [act(open), {}, act(open), {}]);
    const id = s.chat();
    await s.turn(id);
    site.human(true);
    (site.elements[0] as FakeElement).value = "Аня";
    site.human(false);
    const again = await s.turn(id, "готово");
    expect(again?.content).toContain('"Аня"');
    expect(again?.content).not.toContain("не выполнено");
    expect(site.visits).toEqual([SHOP]);
  });

  it("взял управление, пока висела карточка: после «да» ничего не нажато", async () => {
    const site = shop({ name: "Удалить бронь" });
    const s = setup(site, [act(open, click(1))], {
      answer: () => {
        site.human(true);
        setTimeout(() => site.human(false), 60);
        return "accept";
      },
    });
    const done = await s.turn(s.chat());
    expect(s.asked()).toBe(1);
    expect(done?.content).toContain("Твоё действие не выполнено");
    expect(site.log).toEqual([]);
  });

  it("человек ушёл на закрытый сайт — текста модель не получит", async () => {
    const site = new Site({ [SHOP]: [{ name: "Вкладка" }], "http://bank.test/": [{ name: "Счёт 100500" }] });
    const deny: PermissionRule = {
      permission: "web",
      pattern: "bank.test",
      action: "deny",
      source: "проверка",
    };
    const s = setup(site, [act(open), {}, act({ action: "read" }), {}], { rules: [deny] });
    const id = s.chat();
    await s.turn(id);
    site.human(true);
    site.go("http://bank.test/");
    site.human(false);
    const read = await s.turn(id, "готово");
    expect(read?.status).toBe("failed");
    expect(read?.content).not.toContain("100500");
  });

  it("«Стоп» прерывает ожидание", async () => {
    const site = shop({ name: "Вкладка" });
    const s = setup(site, [act(open), {}, act(click(1))]);
    const id = s.chat();
    await s.turn(id);
    site.human(true);
    s.runner.submit(id, { text: "готово" });
    await wait(60);
    s.runner.interrupt(id);
    await s.runner.idle();
    expect(s.last(id)?.status).not.toBe("running");
    expect(site.log).toEqual([]);
  });

  it("человек очистил данные: агенту сказано, почему страницы нет", async () => {
    const site = shop({ name: "Вкладка" });
    const s = setup(site, [act(open), {}, act(click(1)), {}]);
    const id = s.chat();
    await s.turn(id);
    site.emit("Host.closed", { reason: "пользователь очистил данные браузера" });
    const next = await s.turn(id, "дальше");
    expect(next?.status).toBe("failed");
    expect(next?.content).toContain("Начни с open");
  });
});
