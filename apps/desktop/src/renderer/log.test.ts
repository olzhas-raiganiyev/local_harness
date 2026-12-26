import { LogEntry, RpcClientError } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { cleanFilter, dayTitle, firstLine, groupDays, joinEntries, windowError } from "./log.js";

const entry = (day: string, n: number): LogEntry =>
  LogEntry.parse({
    id: `${day}:${n}`,
    at: new Date(`${day}T12:00:00`).toISOString(),
    kind: "action",
    action: "stop",
  });

describe("журнал в настройках (U-06)", () => {
  it("пустые поля отбора в запрос не идут", () => {
    expect(cleanFilter({ group: undefined, threadId: undefined, query: "  " })).toEqual({});
    expect(cleanFilter({ group: "errors", threadId: "t", query: " ключ " })).toEqual({
      group: "errors",
      threadId: "t",
      query: "ключ",
    });
  });

  it("страница и опрос внахлёст — без повторов, порядок прежний", () => {
    const [a, b, c] = [3, 2, 1].map((n) => entry("2026-12-26", n)) as [LogEntry, LogEntry, LogEntry];
    expect(joinEntries([a, b], [b, c])).toEqual([a, b, c]);
  });

  it("дни названы словами, полночь считается по месту", () => {
    const now = new Date(2026, 11, 26, 0, 5);
    expect(dayTitle(new Date(2026, 11, 26, 0, 1).toISOString(), now)).toBe("Сегодня");
    expect(dayTitle(new Date(2026, 11, 25, 23, 59).toISOString(), now)).toBe("Вчера");
    expect(dayTitle(new Date(2026, 10, 3, 9).toISOString(), now)).toBe("3 ноября");
    const days = groupDays(
      [entry("2026-12-26", 2), entry("2026-12-26", 1), entry("2026-12-25", 1)],
      new Date(2026, 11, 26, 18),
    );
    expect(days.map((d) => [d.title, d.entries.length])).toEqual([
      ["Сегодня", 2],
      ["Вчера", 1],
    ]);
  });

  it("подпись свёрнутого сообщения — первая непустая строка", () => {
    expect(firstLine("\n\n  Ты — Tulpar.\nПравила")).toBe("Ты — Tulpar.");
    expect(firstLine("а".repeat(200))).toHaveLength(121);
  });

  it("в журнал идут ошибки окна, но не отказы демона: их он записал сам", () => {
    expect(windowError(new TypeError("x is null"))).toMatchObject({ where: "window", text: "x is null" });
    expect(windowError("строка")).toEqual({ where: "window", text: "строка" });
    expect(windowError(new RpcClientError(-32000, "Память выключена"))).toBeUndefined();
    expect(windowError("ResizeObserver loop completed with undelivered notifications.")).toBeUndefined();
    expect(windowError(undefined)).toBeUndefined();
    expect(windowError(new Error("я".repeat(9000)))?.text).toHaveLength(5000);
  });
});
