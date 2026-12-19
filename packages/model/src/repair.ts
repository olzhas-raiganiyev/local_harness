import type { JsonSchema, ToolCall, ToolSchema } from "./types.js";

/**
 * Ремонт вызовов инструментов (ARCHITECTURE §1, флаг repair.toolCalls).
 * Локальные модели иногда печатают вызов текстом вместо настоящего tool_call.
 * Понимаем три частых формата:
 *   1. <tool_call>{"name": "...", "arguments": {...}}</tool_call>          (Hermes / Qwen)
 *   2. <function=NAME><parameter=KEY>VALUE</parameter>…</function>         (Qwen coder XML)
 *   3. JSON-объект {"name": "...", "arguments"|"parameters": {...}} — голый или в ```json```
 */

export interface TextToolCallResult {
  /** Восстановленные вызовы (только известных инструментов). */
  calls: ToolCall[];
  /** Текст похож на вызов, даже если разобрать не удалось → стоит попросить модель повторить. */
  looksLikeCall: boolean;
}

export const REPAIR_NUDGE =
  "Ты описал вызов инструмента текстом. Вызови инструмент настоящим вызовом (tool_calls), а не текстом.";

let seq = 0;
const nextId = () => `repair_${Date.now().toString(36)}_${seq++}`;

function asCall(name: unknown, args: unknown, known: Set<string>): ToolCall | null {
  if (typeof name !== "string" || !known.has(name)) return null;
  let argStr: string;
  if (typeof args === "string") argStr = args;
  else if (args === undefined || args === null) argStr = "{}";
  else argStr = JSON.stringify(args);
  return { id: nextId(), name, arguments: argStr };
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Все сбалансированные JSON-объекты верхнего уровня в тексте (учитывает строки и экранирование). */
function findJsonObjects(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}" && depth > 0) {
      depth--;
      if (depth === 0 && start !== -1) {
        out.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return out;
}

export function extractTextToolCalls(content: string, toolNames: string[]): TextToolCallResult {
  const known = new Set(toolNames);
  const calls: ToolCall[] = [];
  if (!content) return { calls, looksLikeCall: false };

  // 1. <tool_call>…</tool_call>
  for (const m of content.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) {
    const obj = tryJson(m[1] ?? "") as { name?: unknown; arguments?: unknown } | undefined;
    const c = obj && asCall(obj.name, obj.arguments, known);
    if (c) calls.push(c);
  }

  // 2. <function=NAME> <parameter=KEY>VALUE</parameter> </function>
  for (const m of content.matchAll(/<function=([\w.-]+)>([\s\S]*?)<\/function>/g)) {
    const args: Record<string, unknown> = {};
    for (const p of (m[2] ?? "").matchAll(/<parameter=([\w.-]+)>\s*([\s\S]*?)\s*<\/parameter>/g)) {
      const raw = p[2] ?? "";
      const parsed = tryJson(raw);
      args[p[1] ?? ""] = parsed !== undefined && typeof parsed !== "string" ? parsed : raw;
    }
    const c = asCall(m[1], args, known);
    if (c) calls.push(c);
  }

  // 3. JSON-объекты с name + arguments/parameters (вне уже разобранных тегов)
  if (calls.length === 0) {
    const stripped = content.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "");
    for (const raw of findJsonObjects(stripped)) {
      const obj = tryJson(raw) as
        | { name?: unknown; arguments?: unknown; parameters?: unknown; function?: unknown }
        | undefined;
      if (!obj || typeof obj !== "object") continue;
      const c = asCall(obj.name, obj.arguments ?? obj.parameters, known);
      if (c) calls.push(c);
    }
  }

  const names = toolNames.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const looksLikeCall =
    calls.length > 0 ||
    /<tool_call>|<function=/.test(content) ||
    (names.length > 0 && new RegExp(`"name"\\s*:\\s*"(${names})"|\\b(${names})\\s*\\(\\s*\\{`).test(content));

  return { calls, looksLikeCall };
}

export type ArgsCheck = { ok: true; args: Record<string, unknown> } | { ok: false; error: string };

/**
 * Проверка аргументов по схеме инструмента: JSON-объект, обязательные поля, простые типы.
 * Ошибка формулируется для модели: что не так и как правильно (без traceback).
 */
export function validateToolArgs(call: ToolCall, tool: ToolSchema): ArgsCheck {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments || "{}");
  } catch (e) {
    return {
      ok: false,
      error: `Аргументы ${tool.name} — невалидный JSON (${(e as Error).message}). ${hint(tool)}`,
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: `Аргументы ${tool.name} должны быть JSON-объектом. ${hint(tool)}` };
  }
  const args = parsed as Record<string, unknown>;
  const schema = tool.parameters as { required?: string[]; properties?: Record<string, JsonSchema> };
  const missing = (schema.required ?? []).filter((k) => !(k in args));
  if (missing.length) {
    return {
      ok: false,
      error: `Не хватает аргументов ${missing.join(", ")} для ${tool.name}. ${hint(tool)}`,
    };
  }
  for (const [key, value] of Object.entries(args)) {
    const expected = schema.properties?.[key]?.type;
    if (typeof expected === "string" && !matchesType(value, expected)) {
      return { ok: false, error: `Аргумент ${key} у ${tool.name} должен быть ${expected}. ${hint(tool)}` };
    }
  }
  return { ok: true, args };
}

function matchesType(v: unknown, t: string): boolean {
  switch (t) {
    case "string":
      return typeof v === "string";
    case "integer":
      return Number.isInteger(v);
    case "number":
      return typeof v === "number";
    case "boolean":
      return typeof v === "boolean";
    case "array":
      return Array.isArray(v);
    case "object":
      return typeof v === "object" && v !== null && !Array.isArray(v);
    default:
      return true;
  }
}

function hint(tool: ToolSchema): string {
  const ex = tool.description.split("Пример:")[1]?.trim();
  if (ex) return `Пример: ${ex}`;
  const req = (tool.parameters as { required?: string[] }).required ?? [];
  return req.length ? `Обязательные поля: ${req.join(", ")}.` : "";
}
