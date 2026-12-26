import { describe, expect, it } from "vitest";
import { type DocInfo, type DocsAction, docsReducer, matches, NO_DOCS } from "./documents.js";

const info = (id: string, chat = "a"): DocInfo => ({
  id,
  chat,
  name: `${id}.html`,
  path: `/w/${id}.html`,
  kind: "html",
  url: `tulpar-doc://${id}/${id}.html`,
  version: "1",
  outside: true,
});
const run = (...actions: DocsAction[]) => actions.reduce(docsReducer, NO_DOCS);
const opened = (id: string, chat?: string): DocsAction => ({ type: "opened", doc: info(id, chat) });

describe("вкладки документов (U-04)", () => {
  it("открытый файл сразу выбран; второй раз — та же вкладка со своим видом", () => {
    const s = run(opened("1"), opened("2"), { type: "code", id: "1", on: true }, opened("1"));
    expect(s.docs.map((d) => d.id)).toEqual(["1", "2"]);
    expect(s.active).toEqual({ a: "1" });
    expect(s.docs[0]?.code).toBe(true);
  });

  it("закрыли выбранную — на её месте соседняя; у другого чата ничего не меняется", () => {
    const s = run(opened("1"), opened("x", "b"), opened("2"), opened("3"), {
      type: "selected",
      chat: "a",
      id: "2",
    });
    const once = docsReducer(s, { type: "closed", id: "2" });
    expect(once.active).toEqual({ a: "3", b: "x" });
    const twice = docsReducer(once, { type: "closed", id: "3" });
    expect(twice.active).toEqual({ a: "1", b: "x" });
    expect(docsReducer(twice, { type: "closed", id: "1" })).toMatchObject({ active: { b: "x" } });
    // закрыли не выбранную — выбор прежний
    expect(docsReducer(s, { type: "closed", id: "1" }).active.a).toBe("2");
    expect(docsReducer(s, { type: "closed", id: "нет" })).toBe(s);
  });

  it("панель закрыли — помним, что смотрели последним", () => {
    const s = run(opened("1"), opened("2"), { type: "selected", chat: "a", id: "1" });
    const hidden = docsReducer(s, { type: "selected", chat: "a", id: null });
    expect(hidden.active).toEqual({});
    expect(hidden.last).toEqual({ a: "1" });
  });

  it("файл изменился, пропал и вернулся", () => {
    const s = run(opened("1"), { type: "gone", id: "1" });
    expect(s.docs[0]?.gone).toBe(true);
    expect(docsReducer(s, { type: "changed", id: "1", version: "2" }).docs[0]).toMatchObject({
      gone: false,
      version: "2",
    });
  });

  it("сайты, которые просила страница, — без повторов; открыли интернет — список начинается заново", () => {
    const ask = (host: string): DocsAction => ({ type: "blocked", id: "1", host });
    const s = run(opened("1"), ask("a.test"), ask("b.test"), ask("a.test"));
    expect(s.docs[0]?.asked).toEqual(["a.test", "b.test"]);
    expect(docsReducer(s, ask("b.test"))).toBe(s);
    expect(docsReducer(s, { type: "online", id: "1", on: true }).docs[0]).toMatchObject({
      online: true,
      asked: [],
    });
  });

  it("поиск в тексте: без учёта регистра, совпадения не перекрываются", () => {
    expect(matches("Цена, цены, ЦЕНА", "цен")).toEqual([0, 6, 12]);
    expect(matches("аааа", "аа")).toEqual([0, 2]);
    expect(matches("текст", "")).toEqual([]);
    expect(matches("аааа", "а", 3)).toHaveLength(3);
    // строчная «İ» длиннее заглавной: ищем как есть, места не съезжают
    expect(matches("İ цена", "цена")).toEqual([2]);
  });
});
