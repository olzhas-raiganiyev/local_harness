import { z } from "zod";
import type { Sandbox } from "./sandbox.js";
import type { ToolContext, ToolOutcome, ToolSchema } from "./types.js";
import type { Workspace } from "./workspace.js";

export interface ToolEnv extends ToolContext {
  ws: Workspace;
  sandbox: Sandbox;
  bashTimeoutMs: number;
  /** Python-окружение для документов (P4-02); без него read_file объясняет, как установить. */
  documentsEnv?: string;
  /** Что ещё может читать bash: копии вложений (P4-07). */
  readAllow?: string[];
  /** false — модель не видит картинок: вместо них понятный отказ (P4-03). */
  vision?: boolean;
}

export interface ToolDef<S extends z.ZodObject = z.ZodObject> {
  name: string;
  /** Описание для модели: что делает, когда применять, 1–3 примера вызова. */
  description: string;
  params: S;
  /** Пример аргументов — подставляется в сообщение об ошибке. */
  example: Record<string, unknown>;
  run(args: z.infer<S>, env: ToolEnv): Promise<ToolOutcome>;
}

export function defineTool<S extends z.ZodObject>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

/** JSON Schema параметров из zod: без $schema и без шумных границ MAX_SAFE_INTEGER. */
export function toolSchema(def: ToolDef): ToolSchema {
  const json = z.toJSONSchema(def.params, { io: "input" }) as Record<string, unknown>;
  delete json.$schema;
  return { name: def.name, description: def.description, parameters: clean(json) as Record<string, unknown> };
}

function clean(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      if (
        (k === "maximum" && val === Number.MAX_SAFE_INTEGER) ||
        (k === "minimum" && val === Number.MIN_SAFE_INTEGER)
      )
        continue;
      out[k] = clean(val);
    }
    return out;
  }
  return v;
}

/** Ошибка валидации zod → одна-две строки для модели + пример. */
export function describeIssues(def: ToolDef, error: z.ZodError): string {
  const parts = error.issues.slice(0, 3).map((i) => {
    const at = i.path.length ? i.path.join(".") : "аргументы";
    return `${at}: ${i.message}`;
  });
  return `Неверные аргументы ${def.name} — ${parts.join("; ")}. Пример: ${JSON.stringify(def.example)}`;
}
