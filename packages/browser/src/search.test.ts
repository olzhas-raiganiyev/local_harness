import { describe, expect, it } from "vitest";
import { FakeHost, read } from "./__tests__/fake-host.js";
import { Browser } from "./browser.js";
import { readableUrl } from "./errors.js";
import type { FrameRead } from "./read-page.js";
import { SEARCH_URL, type SearchPage, search } from "./search.js";
import { assemble } from "./snapshot.js";

const hit = (n: number, url = `https://s${n}.test/`) => ({ title: `Т${n}`, url, text: `выдержка ${n}` });

/** Поисковик, который отвечает страницей `page`. */
function engine(page: Partial<SearchPage>) {
  const host = new FakeHost();
  host.reads = [{ hits: [], robot: false, empty: false, ...page } as unknown as FrameRead];
  const browser = new Browser(host, { times: { restMs: 50, quietMs: 50 } });
  return { host, browser };
}

describe("поиск", () => {
  it("запрос уходит в адрес, повторы убираются, вкладка закрывается", async () => {
    const { host, browser } = engine({
      hits: [hit(1), hit(2), hit(1), ...Array.from({ length: 9 }, (_, i) => hit(i + 3))],
    });
    const hits = await search(browser, "чат", "кофе & чай");
    expect(hits).toHaveLength(8);
    expect(hits.map((h) => h.title).slice(0, 3)).toEqual(["Т1", "Т2", "Т3"]);
    const to = host.calls.find((c) => c.method === "Page.navigate")?.params.url;
    expect(to).toBe(`${SEARCH_URL}?q=${encodeURIComponent("кофе & чай").replaceAll("%20", "+")}`);
    expect(host.closed).toEqual(host.opened);
  });

  it("свой адрес поисковика", async () => {
    const { host, browser } = engine({ empty: true });
    expect(await search(browser, "чат", "ф", { url: "http://poisk.test/html/?kl=kz" })).toEqual([]);
    const to = String(host.calls.find((c) => c.method === "Page.navigate")?.params.url);
    expect(to).toMatch(/^http:\/\/poisk\.test\/html\/\?kl=kz&q=/);
  });

  it("проверку на робота и непонятный ответ не выдаёт за «ничего не найдено»", async () => {
    await expect(search(engine({ robot: true }).browser, "чат", "ф")).rejects.toThrow(/Обойти это нельзя/);
    await expect(search(engine({}).browser, "чат", "ф")).rejects.toThrow(/непонятной страницей/);
  });
});

it("адрес для чтения: буквы видно, ссылка от скобок и пробелов не рвётся", () => {
  expect(readableUrl("https://ru.wikipedia.org/wiki/%D0%9A%D0%BE%D1%84%D0%B5_(%D0%B7)?a=1%2F2%20b")).toBe(
    "https://ru.wikipedia.org/wiki/Кофе_%28з%29?a=1%2F2%20b",
  );
  expect(readableUrl("https://a.test/%FF")).toBe("https://a.test/%FF");
});

it("меню складывается отдельно, даже если оно внутри фрейма", () => {
  const at = { context: 1, first: 1, next: 1 };
  const inner = {
    read: read({ url: "http://b.test/", lines: [{ side: ["меню фрейма"] }, "форма"] }),
    at,
    inside: new Map(),
  };
  const s = assemble({
    read: read({ lines: [{ side: ["меню", { frame: 1, name: "" }] }, "текст", { frame: 0, name: "" }] }),
    at,
    inside: new Map([
      [0, inner],
      [1, { read: read({ lines: ["поиск"] }), at, inside: new Map() }],
    ]),
  });
  expect(s.lines).toEqual(["текст", "iframe (b.test):", "  форма"]);
  expect(s.side).toEqual(["меню", "iframe:", "  поиск", "меню фрейма"]);
});
