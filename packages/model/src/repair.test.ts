import { describe, expect, it } from "vitest";
import { extractTextToolCalls, validateToolArgs } from "./repair.js";
import type { ToolSchema } from "./types.js";

const NAMES = ["read_file", "write_file"];

describe("extractTextToolCalls", () => {
  it("формат <tool_call>{json}</tool_call>", () => {
    const r = extractTextToolCalls(
      'Сейчас прочитаю.\n<tool_call>{"name": "read_file", "arguments": {"path": "/a"}}</tool_call>',
      NAMES,
    );
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]?.name).toBe("read_file");
    expect(JSON.parse(r.calls[0]?.arguments ?? "")).toEqual({ path: "/a" });
    expect(r.looksLikeCall).toBe(true);
  });

  it("формат Qwen XML <function=…><parameter=…>", () => {
    const r = extractTextToolCalls(
      "<function=write_file>\n<parameter=path>/tmp/x.txt</parameter>\n<parameter=content>привет\nмир</parameter>\n</function>",
      NAMES,
    );
    expect(r.calls).toHaveLength(1);
    expect(JSON.parse(r.calls[0]?.arguments ?? "")).toEqual({ path: "/tmp/x.txt", content: "привет\nмир" });
  });

  it("JSON в ```json``` с parameters", () => {
    const r = extractTextToolCalls(
      'Вызову:\n```json\n{"name": "read_file", "parameters": {"path": "/b"}}\n```',
      NAMES,
    );
    expect(r.calls.map((c) => c.name)).toEqual(["read_file"]);
  });

  it("неизвестный инструмент не восстанавливается", () => {
    const r = extractTextToolCalls('<tool_call>{"name": "rm_rf", "arguments": {}}</tool_call>', NAMES);
    expect(r.calls).toEqual([]);
    expect(r.looksLikeCall).toBe(true);
  });

  it("похоже на вызов, но не разбирается → looksLikeCall", () => {
    const r = extractTextToolCalls('Надо вызвать read_file({"path": /broken', NAMES);
    expect(r.calls).toEqual([]);
    expect(r.looksLikeCall).toBe(true);
  });

  it("обычный текст и JSON-данные без name — не вызов", () => {
    const r = extractTextToolCalls('Итог: {"north": 160.5, "south": 99.5}', NAMES);
    expect(r.calls).toEqual([]);
    expect(r.looksLikeCall).toBe(false);
  });
});

const READ: ToolSchema = {
  name: "read_file",
  description: 'Прочитать файл. Пример: {"path": "/ws/a.txt"}',
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, limit: { type: "integer" } },
    required: ["path"],
  },
};

describe("validateToolArgs", () => {
  it("валидные аргументы", () => {
    const r = validateToolArgs(
      { id: "1", name: "read_file", arguments: '{"path": "/a", "limit": 10}' },
      READ,
    );
    expect(r).toEqual({ ok: true, args: { path: "/a", limit: 10 } });
  });

  it("невалидный JSON → ошибка с примером", () => {
    const r = validateToolArgs({ id: "1", name: "read_file", arguments: "{path: /a}" }, READ);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('Пример: {"path": "/ws/a.txt"}');
  });

  it("нет обязательного поля", () => {
    const r = validateToolArgs({ id: "1", name: "read_file", arguments: "{}" }, READ);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("Не хватает аргументов path");
  });

  it("неверный тип", () => {
    const r = validateToolArgs(
      { id: "1", name: "read_file", arguments: '{"path": "/a", "limit": "10"}' },
      READ,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("limit");
  });
});
