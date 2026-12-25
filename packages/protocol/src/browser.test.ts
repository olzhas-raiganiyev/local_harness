import { describe, expect, it } from "vitest";
import { BrowserCommand, BrowserEvent, browserRefusal, ServerRequests } from "./index.js";

describe("команды браузера", () => {
  it("в списке нет ничего, что даёт куки, файлы, чужие вкладки или снимок всего браузера", () => {
    for (const c of BrowserCommand.options)
      expect(c).not.toMatch(/^(Network|Storage|Browser|Fetch|IO|SystemInfo)\.|Cookie|createTarget|addScript/);
    const send = ServerRequests["browser/send"].params;
    const base = { requestId: "brw_1", tab: "tab_1" };
    expect(send.safeParse({ ...base, method: "Page.navigate" }).success).toBe(true);
    expect(send.safeParse({ ...base, method: "Network.getAllCookies" }).success).toBe(false);
  });

  it("окно отказывает: адреса не http и скрипт без изолированной среды", () => {
    expect(browserRefusal("Page.navigate", { url: "https://a.test/" })).toBeNull();
    for (const url of ["file:///etc/passwd", "javascript:1", "chrome://gpu", " file:///x", undefined])
      expect(browserRefusal("Page.navigate", { url })).toMatch(/http/);
    expect(browserRefusal("Runtime.evaluate", { expression: "1" })).toMatch(/изолированной/);
    expect(browserRefusal("Runtime.evaluate", { expression: "1", contextId: 3 })).toBeNull();
    expect(browserRefusal("Page.enable")).toBeNull();
  });

  it("событие вне списка не проходит", () => {
    const e = { tab: "tab_1", params: {} };
    expect(BrowserEvent.safeParse({ ...e, name: "Host.closed" }).success).toBe(true);
    expect(BrowserEvent.safeParse({ ...e, name: "Network.responseReceived" }).success).toBe(false);
  });
});
