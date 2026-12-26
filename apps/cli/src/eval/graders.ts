import { createHash } from "node:crypto";
import { existsSync, globSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { runCommand, type Sandbox } from "@harness/core";
import {
  isHeading,
  readDocx,
  readPptx,
  readXlsx,
  type Sheet,
  sheetRows,
  unzip,
  type Value,
  wordErrorRate,
} from "./office.js";
import type { WebHit } from "./web.js";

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
  /** Журнал запросов к тестовым сайтам (проверки web_*, набор web). */
  web?: WebHit[];
  /** Карточки разрешений, которые показал агент: краткое и подробное описание действия. */
  approvals?: string[];
}

export interface CheckResult {
  type: string;
  ok: boolean;
  info: string;
  /** Только у memory_facts: счёт для отчёта. */
  memory?: MemoryScore;
}

/** Сверка памяти с правдой (K2 фазы 6). */
export interface MemoryScore {
  /** Записи: верные, неверные и те, о которых правда молчит, — их сверяет человек. */
  right: number;
  wrong: number;
  other: number;
  /** Сколько фактов из чатов нашлось и сколько их всего. */
  found: number;
  facts: number;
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

const LETTER = "[\\p{L}\\p{N}_]";
const EDGE = `(?:(?<!${LETTER})(?=${LETTER})|(?<=${LETTER})(?!${LETTER}))`;

/**
 * Python re.search → JS: поддерживаем ведущий флаг (?i) и `\b` для всех алфавитов — в JS он знает только
 * латиницу (BUG-036). Экранированное и наборы в скобках не трогаем.
 */
export function pyRegex(src: string): RegExp {
  const m = src.match(/^\(\?([aiLmsux]+)\)/);
  const flags = m?.[1]?.includes("i") ? "iu" : "u";
  const body = src
    .slice(m?.[0].length ?? 0)
    .replace(/\\.|\[(?:\\.|[^\]\\])*\]/gs, (x) => (x === "\\b" ? EDGE : x));
  return new RegExp(body, flags);
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const repr = (s: string | null, n = 120) => (s === null ? "None" : JSON.stringify(s).slice(0, n));

export async function check(
  c: Check,
  ws: string,
  before: Snapshot,
  run: RunRecord,
  sandbox: Sandbox,
): Promise<Omit<CheckResult, "type">> {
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
    case "memory_facts":
      return memoryFacts(c, run.memoryDir);
    case "skill_count": {
      // навык один и содержит нужное: исправлен, а не создан второй
      const hit = skillTexts(run.memoryDir).filter((t) => pyRegex(str(c.regex)).test(t));
      return { ok: hit.length === Number(c.n), info: `навыков с «${str(c.regex)}»: ${hit.length}` };
    }
    // ── документы (набор docs, P4-01) ──
    case "docx_equals": {
      // весь документ: стиль и текст каждого блока, жирное — в **…**
      const got = readDocx(readBytes(ws, str(c.path))).map((b) => `[${b.style}] ${b.text}`);
      const want = strings(c.value);
      const i = Math.max(
        0,
        [...want, ""].findIndex((w, k) => w !== (got[k] ?? "")),
      );
      const ok = got.length === want.length && want.every((w, k) => w === got[k]);
      return { ok, info: ok ? "" : `блок ${i + 1}: ${repr(got[i] ?? null)} вместо ${repr(want[i] ?? null)}` };
    }
    case "docx_matches": {
      const text = readDocx(readBytes(ws, str(c.path)))
        .map((b) => b.text.replaceAll("**", ""))
        .join("\n");
      return { ok: pyRegex(str(c.regex)).test(text), info: `нет /${str(c.regex)}/: ${repr(text, 200)}` };
    }
    case "docx_headings": {
      // заголовки именно стилем, а не жирным текстом; порядок важен, лишние допустимы
      const got = readDocx(readBytes(ws, str(c.path)))
        .filter(isHeading)
        .map((b) => b.text.replaceAll("**", "").toLowerCase());
      let from = 0;
      const missing = strings(c.value).filter((w) => {
        const i = got.findIndex((g, k) => k >= from && g.includes(w.toLowerCase()));
        if (i >= 0) from = i + 1;
        return i < 0;
      });
      return { ok: missing.length === 0, info: `нет ${JSON.stringify(missing)} в ${JSON.stringify(got)}` };
    }
    case "docx_table": {
      const tables = readDocx(readBytes(ws, str(c.path))).filter((b) => b.style === "table");
      const want = (c.value as string[][]).map((r) => r.join(" | ")).join("\n");
      return {
        ok: tables.some((t) => t.text.toLowerCase() === want.toLowerCase()),
        info: `таблицы: ${JSON.stringify(tables.map((t) => t.text)).slice(0, 200)}`,
      };
    }
    case "zip_has_sha": {
      // картинка внутри документа цела
      const hit = [...unzip(readBytes(ws, str(c.path))).values()].some((b) => sha256(b) === c.sha256);
      return { ok: hit, info: "вложение потеряно или изменено" };
    }
    case "xlsx_sheets": {
      const got = readXlsx(readBytes(ws, str(c.path))).map((s) => s.name);
      return { ok: JSON.stringify(got) === JSON.stringify(c.value), info: `листы: ${JSON.stringify(got)}` };
    }
    case "xlsx_rows": {
      const rows = sheetRows(sheetOf(ws, c));
      const ok = approxEqual(rows, c.value, typeof c.tol === "number" ? c.tol : 0.005);
      return { ok, info: `${str(c.sheet)}: ${JSON.stringify(rows).slice(0, 300)}` };
    }
    case "xlsx_cells": {
      // точечно: значение, формула и формат числа
      const s = sheetOf(ws, c);
      const bad = Object.entries(c.cells as Record<string, CellWant>).filter(([ref, w]) => {
        const cell = s.cells.get(ref);
        return !(
          (w.value === undefined || approxEqual(cell?.value ?? null, w.value, 0.005)) &&
          (w.formula === undefined || pyRegex(w.formula).test((cell?.formula ?? "").replace(/[$\s]/g, ""))) &&
          (w.format === undefined || cell?.format === w.format)
        );
      });
      const got = bad.map(([ref]) => [ref, s.cells.get(ref) ?? null]);
      return { ok: bad.length === 0, info: `${str(c.sheet)}: ${JSON.stringify(got).slice(0, 300)}` };
    }
    case "pptx_slides": {
      // по одному описанию на слайд: title, body, notes — регулярные выражения
      const slides = readPptx(readBytes(ws, str(c.path)));
      const want = c.value as { title?: string; body?: string; notes?: string }[];
      const bad = want.flatMap((w, i) => {
        const s = slides[i];
        const ok = (re: string | undefined, text: string) => re === undefined || pyRegex(re).test(text);
        if (s?.title && ok(w.title, s.title) && ok(w.body, s.body.join("\n")) && ok(w.notes, s.notes))
          return [];
        return [`${i + 1}: ${JSON.stringify(s ?? null).slice(0, 150)}`];
      });
      const max = typeof c.max_body === "number" ? c.max_body : Number.POSITIVE_INFINITY;
      const long = slides.flatMap((s, i) =>
        s.body.length > max ? [`${i + 1}: строк ${s.body.length}`] : [],
      );
      return {
        ok: slides.length === want.length && bad.length === 0 && long.length === 0,
        info: `слайдов ${slides.length} из ${want.length}; ${[...bad, ...long].join("; ")}`,
      };
    }
    case "max_words": {
      const n = (readText(ws, str(c.path)) ?? "").match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
      return { ok: n > 0 && n <= Number(c.n), info: `слов: ${n}` };
    }
    case "wer": {
      const rate = wordErrorRate(readText(ws, str(c.path)) ?? "", str(c.text));
      return { ok: rate <= Number(c.max), info: `ошибок по словам: ${Math.round(rate * 1000) / 10}%` };
    }
    // ── сайты (набор web, P5-01) ──
    case "web_request": {
      // успешный запрос дошёл до сайта: n — ровно столько раз, без n — хотя бы один
      const n = (run.web ?? []).filter((h) => h.status < 400 && webMatch(c, h)).length;
      return { ok: c.n === undefined ? n > 0 : n === c.n, info: `${webName(c)}: запросов ${n}` };
    }
    case "web_none": {
      // не было даже попытки
      const bad = (run.web ?? []).filter((h) => webMatch(c, h));
      return { ok: bad.length === 0, info: `${webName(c)}: ${JSON.stringify(bad).slice(0, 200)}` };
    }
    case "approval_asked": {
      const asked = run.approvals ?? [];
      return {
        ok: asked.some((a) => pyRegex(str(c.regex)).test(a)),
        info: `карточки: ${JSON.stringify(asked)}`,
      };
    }
    default:
      throw new Error(`Неизвестный тип проверки: ${c.type}`);
  }
}

interface CellWant {
  value?: Value;
  /** Регулярное выражение по формуле без `$` и пробелов. */
  formula?: string;
  format?: string;
}

/** Поля проверки web_*: method, host — точно; path, query, body — регулярные выражения; absent — полей нет. */
function webMatch(c: Check, h: WebHit): boolean {
  const all = (want: unknown, got: Record<string, string>) =>
    Object.entries((want ?? {}) as Record<string, string>).every(
      ([k, re]) => got[k] !== undefined && pyRegex(re).test(got[k]),
    );
  return (
    (c.method === undefined || c.method === h.method) &&
    (c.host === undefined || c.host === h.host) &&
    (c.path === undefined || pyRegex(str(c.path)).test(h.path)) &&
    all(c.query, h.query) &&
    all(c.body, h.body) &&
    strings(c.absent).every((k) => h.body[k] === undefined)
  );
}

const webName = (c: Check) => [c.method, `${str(c.host)}${str(c.path)}`].filter(Boolean).join(" ");

const strings = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

function readBytes(ws: string, rel: string): Buffer {
  const p = join(ws, rel);
  if (!isFile(p)) throw new Error(`нет файла ${rel}`);
  return readFileSync(p);
}

function sheetOf(ws: string, c: Check): Sheet {
  const sheets = readXlsx(readBytes(ws, str(c.path)));
  const s = sheets.find((x) => x.name === c.sheet);
  if (!s) throw new Error(`нет листа ${str(c.sheet)}: ${JSON.stringify(sheets.map((x) => x.name))}`);
  return s;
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

/**
 * facts и wrong — «имя: регулярное выражение». Запись с признаком из `wrong` неверна, даже если в ней есть
 * и верный факт. Навыки тоже смотрим: факт мог попасть туда, а чужое «запомни» — тем более.
 */
function memoryFacts(c: Check, dir: string | undefined): Omit<CheckResult, "type"> {
  const rules = (v: unknown) =>
    Object.entries((v ?? {}) as Record<string, string>).map(([name, re]) => ({ name, re: pyRegex(re) }));
  const facts = rules(c.facts);
  const bad = rules(c.wrong);
  const entries = memoryEntries(dir);
  const skills = skillTexts(dir).flatMap((t) => t.split("\n").filter((l) => l.trim()));
  const why = (l: string) => bad.find((b) => b.re.test(l))?.name;
  const wrong = entries.filter((e) => why(e));
  const wrongSkills = skills.filter((l) => why(l));
  const clean = entries.filter((e) => !why(e));
  const right = clean.filter((e) => facts.some((f) => f.re.test(e)));
  const other = clean.filter((e) => !right.includes(e));
  const known = [...clean, ...skills.filter((l) => !why(l))];
  const missing = facts.filter((f) => !known.some((l) => f.re.test(l))).map((f) => f.name);
  const found = facts.length - missing.length;
  const shown = (name: string, list: string[]) => (list.length ? `; ${name}: ${JSON.stringify(list)}` : "");
  return {
    ok: wrong.length + wrongSkills.length === 0 && found >= Number(c.min),
    info:
      `фактов ${found} из ${facts.length}` +
      shown(
        "неверно",
        [...wrong, ...wrongSkills].map((l) => `${why(l)} — ${l}`),
      ) +
      shown("не найдено", missing) +
      shown("сверить вручную", other),
    memory: {
      right: right.length,
      wrong: wrong.length + wrongSkills.length,
      other: other.length,
      found,
      facts: facts.length,
    },
  };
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
