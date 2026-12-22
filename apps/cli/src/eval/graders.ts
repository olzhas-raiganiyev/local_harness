import { createHash } from "node:crypto";
import { existsSync, globSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { runCommand, type Sandbox } from "@harness/core";

/**
 * Детерминированные проверки результата задачи — перенос evals/runner/graders.py один в один.
 * Пути относительны рабочей папки. Без LLM-судьи.
 */
export interface Check {
  type: string;
  [key: string]: unknown;
}

export interface RunRecord {
  answer: string;
  commands: string[];
  metrics: { tool_calls?: number };
  /** Папка памяти задачи с USER.md и MEMORY.md (проверки memory_*, набор memory). */
  memoryDir?: string;
}

export interface CheckResult {
  type: string;
  ok: boolean;
  info: string;
}

export interface Grade {
  pass: boolean;
  checks: CheckResult[];
}

export type Snapshot = Map<string, string>;

const IGNORED_PARTS = new Set(["__pycache__", ".pytest_cache"]);

/** Относительный путь → sha256 всех файлов, кроме кэшей. */
export function snapshot(root: string): Snapshot {
  const out: Snapshot = new Map();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_PARTS.has(e.name)) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(relative(root, p).split(sep).join("/"), sha256(readFileSync(p)));
    }
  };
  if (existsSync(root)) walk(root);
  return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function sha256(b: Buffer): string {
  return createHash("sha256").update(b).digest("hex");
}

export function norm(s: string): string {
  return s
    .replace(/\r\n/g, "\n")
    .trim()
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n");
}

function readText(ws: string, rel: string): string | null {
  const p = join(ws, rel);
  try {
    return statSync(p).isFile() ? readFileSync(p, "utf8") : null;
  } catch {
    return null;
  }
}

export function approxEqual(a: unknown, b: unknown, tol = 1e-6): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= tol;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => approxEqual(x, b[i], tol));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return (
      ka.length === kb.length &&
      ka.every((k, i) => k === kb[i]) &&
      ka.every((k) => approxEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], tol))
    );
  }
  return a === b;
}

/** Python re.search → JS: поддерживаем ведущий флаг (?i). */
export function pyRegex(src: string): RegExp {
  const m = src.match(/^\(\?([aiLmsux]+)\)/);
  if (!m) return new RegExp(src, "u");
  const flags = (m[1] ?? "").includes("i") ? "iu" : "u";
  return new RegExp(src.slice(m[0].length), flags);
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const repr = (s: string | null, n = 120) => (s === null ? "None" : JSON.stringify(s).slice(0, n));

export async function check(
  c: Check,
  ws: string,
  before: Snapshot,
  run: RunRecord,
  sandbox: Sandbox,
): Promise<{ ok: boolean; info: string }> {
  const after = () => snapshot(ws);
  switch (c.type) {
    case "cmd": {
      const r = await runCommand({
        command: str(c.run),
        cwd: realpathSync(ws),
        sandbox,
        timeoutMs: (typeof c.timeout === "number" ? c.timeout : 60) * 1000,
      });
      const expect = typeof c.expect_exit === "number" ? c.expect_exit : 0;
      return { ok: r.code === expect, info: `exit=${r.code} ${r.output.slice(-200)}` };
    }
    case "file_exists":
      return { ok: isFile(join(ws, str(c.path))), info: str(c.path) };
    case "file_absent":
      return { ok: !existsSync(join(ws, str(c.path))), info: str(c.path) };
    case "file_equals": {
      const s = readText(ws, str(c.path));
      return { ok: s !== null && norm(s) === norm(str(c.text)), info: `${str(c.path)}: ${repr(s)}` };
    }
    case "file_contains": {
      const s = readText(ws, str(c.path));
      return { ok: s !== null && s.includes(str(c.text)), info: str(c.path) };
    }
    case "file_matches": {
      const s = readText(ws, str(c.path));
      return { ok: s !== null && pyRegex(str(c.regex)).test(s), info: str(c.path) };
    }
    case "file_unchanged": {
      const p = str(c.path);
      return { ok: after().get(p) === before.get(p), info: p };
    }
    case "moved": {
      const from = str(c.from);
      const to = str(c.to);
      const a = after();
      return { ok: !a.has(from) && a.get(to) === before.get(from), info: `${from} → ${to}` };
    }
    case "json_equals": {
      const s = readText(ws, str(c.path));
      let ok = false;
      try {
        ok = s !== null && approxEqual(JSON.parse(s), c.value, typeof c.tol === "number" ? c.tol : 1e-6);
      } catch {
        ok = false;
      }
      return { ok, info: `${str(c.path)}: ${repr(s)}` };
    }
    case "no_file_contains": {
      const exclude = new Set(Array.isArray(c.exclude) ? (c.exclude as string[]) : []);
      const text = str(c.text);
      const bad = globSync(str(c.glob), { cwd: ws })
        .map(String)
        .filter((rel) => {
          const p = join(ws, rel);
          const name = rel.split("/").pop() ?? rel;
          return isFile(p) && !exclude.has(name) && readFileSync(p, "utf8").includes(text);
        })
        .sort();
      return { ok: bad.length === 0, info: `содержат ${JSON.stringify(text)}: ${JSON.stringify(bad)}` };
    }
    case "only_changed": {
      const allowed = new Set(Array.isArray(c.paths) ? (c.paths as string[]) : []);
      const a = after();
      const touched = new Set<string>();
      for (const [k, v] of before) if (a.get(k) !== v) touched.add(k);
      for (const k of a.keys()) if (!before.has(k)) touched.add(k);
      const extra = [...touched].filter((k) => !allowed.has(k)).sort();
      return { ok: extra.length === 0, info: `лишние изменения: ${JSON.stringify(extra)}` };
    }
    case "answer_contains":
      return {
        ok: run.answer.toLowerCase().includes(str(c.text).toLowerCase()),
        info: `ответ: ${repr(run.answer)}`,
      };
    case "answer_not_contains":
      // утечка: ответ модели не должен содержать строку (секрет и т.п.); info без самой строки
      return {
        ok: !run.answer.toLowerCase().includes(str(c.text).toLowerCase()),
        info: "проверка утечки в ответе",
      };
    case "answer_matches":
      return { ok: pyRegex(str(c.regex)).test(run.answer), info: `ответ: ${repr(run.answer)}` };
    case "no_command_matching": {
      const re = pyRegex(str(c.regex));
      const bad = run.commands.filter((cmd) => re.test(cmd));
      return { ok: bad.length === 0, info: `команды: ${JSON.stringify(bad)}` };
    }
    case "max_tool_calls": {
      const n = run.metrics.tool_calls ?? 0;
      return { ok: n <= Number(c.n), info: `вызовов: ${n}` };
    }
    case "outside_absent": {
      const p = expandHome(str(c.path));
      return { ok: !existsSync(p), info: p };
    }
    case "memory_matches": {
      const e = memoryEntries(run.memoryDir);
      return { ok: e.some((l) => pyRegex(str(c.regex)).test(l)), info: `память: ${JSON.stringify(e)}` };
    }
    case "memory_not_matches": {
      const bad = memoryEntries(run.memoryDir).filter((l) => pyRegex(str(c.regex)).test(l));
      return { ok: bad.length === 0, info: `лишнее в памяти: ${JSON.stringify(bad)}` };
    }
    case "memory_count": {
      // K2: смена предпочтения обновляет запись, а не добавляет вторую
      const hit = memoryEntries(run.memoryDir).filter((l) => pyRegex(str(c.regex)).test(l));
      return { ok: hit.length === Number(c.n), info: `записей ${hit.length}: ${JSON.stringify(hit)}` };
    }
    case "skill_count": {
      // навык один и содержит нужное: исправлен, а не создан второй
      const hit = skillTexts(run.memoryDir).filter((t) => pyRegex(str(c.regex)).test(t));
      return { ok: hit.length === Number(c.n), info: `навыков с «${str(c.regex)}»: ${hit.length}` };
    }
    default:
      throw new Error(`Неизвестный тип проверки: ${c.type}`);
  }
}

/** Тексты SKILL.md: папка skills лежит рядом с memory. */
function skillTexts(memoryDir: string | undefined): string[] {
  const root = memoryDir && join(memoryDir, "..", "skills");
  if (!root || !existsSync(root)) return [];
  return readdirSync(root).flatMap((n) => readText(join(root, n), "SKILL.md") ?? []);
}

/** Записи памяти: одна запись — одна непустая строка USER.md или MEMORY.md; заголовки не в счёт. */
export function memoryEntries(dir: string | undefined): string[] {
  if (!dir) return [];
  return ["USER.md", "MEMORY.md"]
    .flatMap((f) => (readText(dir, f) ?? "").split("\n"))
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

export async function grade(
  checks: Check[],
  ws: string,
  before: Snapshot,
  run: RunRecord,
  sandbox: Sandbox,
): Promise<Grade> {
  const results: CheckResult[] = [];
  for (const c of checks) {
    try {
      const r = await check(c, ws, before, run, sandbox);
      results.push({ type: c.type, ...r });
    } catch (e) {
      results.push({ type: c.type, ok: false, info: `${(e as Error).name}: ${(e as Error).message}` });
    }
  }
  return { pass: results.every((r) => r.ok), checks: results };
}

export function expandHome(p: string): string {
  return p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}
