import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Transport } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrowserLink, type Pages } from "./browser-link.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-app-log-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Демон понарошку: журнал отдаёт готовым файлом. */
function setup() {
  const got: { method: string; params: unknown }[] = [];
  const made = join(dir, "из-демона.txt");
  const pages: Pages = { open: async () => {}, close: () => {}, closeAll: () => {}, send: async () => ({}) };
  const connect = async (): Promise<Transport> => {
    let toApp: (t: string) => void = () => {};
    let gone: (r: string) => void = () => {};
    return {
      send: (t) => {
        const m = JSON.parse(t);
        got.push(m);
        if (m.method === "log/export") writeFileSync(made, "Журнал Tulpar AI");
        const result = m.method === "log/export" ? { file: made, records: 1 } : {};
        setImmediate(() => toApp(JSON.stringify({ jsonrpc: "2.0", id: m.id, result })));
      },
      onMessage: (cb) => {
        toApp = cb;
      },
      onClose: (cb) => {
        gone = cb;
      },
      close: () => gone("закрыто"),
    };
  };
  return { link: new BrowserLink(() => pages, connect), got, made };
}
const URL = "ws://127.0.0.1:1/?ticket=x";

describe("приложение и журнал (U-06)", () => {
  it("ошибка до связи с агентом не теряется и уходит один раз", async () => {
    const { link, got } = setup();
    link.report("app", new Error("раз"));
    link.report("window", "Страница упала: crashed");
    expect(got).toEqual([]);
    await link.attach(URL);
    link.report("browser", "три");
    const reports = got.filter((m) => m.method === "log/report").map((m) => m.params);
    expect(reports).toMatchObject([
      { where: "app", text: "раз", stack: expect.stringContaining("app-log.test") },
      { where: "window", text: "Страница упала: crashed" },
      { where: "browser", text: "три" },
    ]);
  });

  it("журнал сохраняется туда, куда выбрали, лишней копии не остаётся", async () => {
    const { link, got, made } = setup();
    const to = join(dir, "Журнал.txt");
    await expect(link.saveLog({}, to)).rejects.toThrow("не на связи");
    await link.attach(URL);
    await link.saveLog({ group: "errors" }, to);
    expect(readFileSync(to, "utf8")).toBe("Журнал Tulpar AI");
    expect(existsSync(made)).toBe(false);
    expect(got.at(-1)?.params).toEqual({ group: "errors" });
    await expect(link.saveLog({}, join(dir, "нет", "Журнал.txt"))).rejects.toThrow();
    expect(existsSync(made)).toBe(false);
  });
});
