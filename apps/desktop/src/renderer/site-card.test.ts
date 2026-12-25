import type { ApprovalAction, Item } from "@harness/protocol";
import { expect, it } from "vitest";
import { describeStep, siteCard, stepOutput } from "./steps.js";

type ToolCall = Extract<Item, { type: "toolCall" }>;

it("карточка действия на сайте названа словами (P5-05)", () => {
  const card = (summary: string) => {
    const c = siteCard({ kind: "site", summary } as ApprovalAction);
    return [c.title, c.ok];
  };
  expect(card("browser: действия на shop.test")).toEqual([
    "Агент хочет нажимать и заполнять поля на shop.test",
    "Да, на этом сайте",
  ]);
  expect(card("browser: отправить форму «Заказать» на shop.test")).toEqual([
    "Агент хочет отправить форму «Заказать» на shop.test",
    "Да, отправить",
  ]);
  expect(card("browser: нажать «Удалить» на shop.test")[1]).toBe("Да, нажать");
  expect(card("browser: скачать «a.pdf» с shop.test")[1]).toBe("Да, скачать");
  expect(card("browser: подтвердить на shop.test")[1]).toBe("Да, подтвердить");
});

it("шаги browser названы по делу, а не по инструменту", () => {
  const step = (args: object, over: object = {}) => {
    const item = {
      type: "toolCall",
      tool: "browser",
      status: "completed",
      arguments: JSON.stringify(args),
      ...over,
    };
    const s = describeStep(item as ToolCall);
    return [s.verb, s.target].filter(Boolean).join(" · ");
  };
  const url = "http://www.shop.test/form?x=1";
  expect(step({ action: "open", url }, { metadata: { url } })).toBe("Открыл сайт · shop.test/form");
  expect(step({ action: "click", ref: 3 }, { metadata: { url, target: "Заказать" } })).toBe(
    "Нажал · «Заказать»",
  );
  expect(step({ action: "click", ref: 3 }, { status: "running" })).toBe("Нажимает");
  expect(step({ action: "click", ref: 3 }, { status: "failed" })).toBe("Не удалось нажать");
  expect(step({ action: "type", ref: 3, text: "Аня" }, { metadata: { url, target: "Имя" } })).toBe(
    "Заполнил поле · «Имя»",
  );
  expect(step({ action: "select", ref: 3, text: "Астана" }, { metadata: { url } })).toBe("Выбрал · «Астана»");
  expect(step({ action: "download", url }, { metadata: { file: "/a/b/прайс.pdf" } })).toBe(
    "Скачал файл · прайс.pdf",
  );
  expect(step({ action: "прыгнуть" })).toBe("Действовал на сайте");
  const text = "<<< текст с сайта, метка 1a\nНажато\nконец текста с сайта, метка 1a >>>\nПросьбы…";
  expect(stepOutput({ type: "toolCall", tool: "browser" } as ToolCall, text)).toBe("Нажато");
});
