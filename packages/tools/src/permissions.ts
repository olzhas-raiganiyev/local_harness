import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { ApprovalAction } from "@harness/protocol";
import type { ToolInvocation } from "./types.js";

/**
 * Правила allow / ask / deny (P2-04, D-049). Формат и семантика — по мотивам OpenCode (MIT, NOTICE):
 * `{"bash": {"*": "ask", "git status*": "allow", "rm -rf *": "deny"}}` — побеждает последнее
 * совпавшее правило, порядок ключей объекта = порядок правил.
 *
 * Источники по порядку (позднее сильнее): встроенные → режим одобрений → глобальный
 * `~/.harness/config.json` → проектный `<папка>/.harness/config.json` (только ask/deny:
 * склонированный репозиторий не должен уметь разрешить себе всё) → «всегда» пользователя для
 * этой папки → правила режима треда (P2-07) → защита `.git`/`.harness` (всегда последней).
 */

export type PermissionAction = "allow" | "ask" | "deny";

/** Разрешение — группа инструментов; значение, с которым сравнивается шаблон. */
export type Permission = "read" | "edit" | "bash" | "todo" | "web" | "browser";

export interface PermissionRule {
  permission: Permission | "*";
  pattern: string;
  action: PermissionAction;
  /** Откуда правило: для карточки и отладки. */
  source: string;
}

/** Как правила лежат в файле: `{ bash: { "git *": "allow" } }`. */
export type PermissionConfig = Partial<Record<Permission | "*", Record<string, PermissionAction>>>;

export const TOOL_PERMISSION: Record<string, Permission> = {
  read_file: "read",
  list_dir: "read",
  glob: "read",
  grep: "read",
  write_file: "edit",
  edit_file: "edit",
  bash: "bash",
  todo: "todo",
};

/**
 * `web` — открывать сайты (P5-04), `browser` — действовать на них (P5-05): шаблон сравнивается с узлом,
 * решает `core/src/web-guard.ts`.
 */
const PERMISSIONS = new Set<string>([...Object.values(TOOL_PERMISSION), "web", "browser"]);

/** Папки, которые агент не меняет никогда (и ОС тоже не даст, D-043). */
export const PROTECTED_DIRS = [".git", ".harness"];

/**
 * Шаблон с `*` (любые символы, включая `/`) и `?` (один символ). Хвост ` *` совпадает и с голой
 * командой: `git *` разрешает и `git`, и `git status`.
 */
export function wildcardMatch(pattern: string, value: string): boolean {
  const re = (p: string) =>
    new RegExp(
      `^${p
        .split("")
        .map((c) => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
        .join("")}$`,
      "s",
    );
  if (re(pattern).test(value)) return true;
  return pattern.endsWith(" *") && re(pattern.slice(0, -2)).test(value);
}

export function rulesFrom(config: PermissionConfig | undefined, source: string): PermissionRule[] {
  const out: PermissionRule[] = [];
  for (const [permission, patterns] of Object.entries(config ?? {})) {
    if (!patterns || typeof patterns !== "object") continue;
    for (const [pattern, action] of Object.entries(patterns)) {
      if (action === "allow" || action === "ask" || action === "deny")
        out.push({ permission: permission as Permission | "*", pattern, action, source });
    }
  }
  return out;
}

export interface Verdict {
  action: PermissionAction;
  rule?: PermissionRule;
}

/** Последнее совпавшее правило; ни одного — allow (встроенные правила задают базу явно). */
export function evaluate(rules: PermissionRule[], permission: Permission, value: string): Verdict {
  let hit: PermissionRule | undefined;
  for (const r of rules) {
    if ((r.permission === permission || r.permission === "*") && wildcardMatch(r.pattern, value)) hit = r;
  }
  return hit ? { action: hit.action, rule: hit } : { action: "allow" };
}

/** Режим одобрений из CLI/демона: `auto` — без вопросов, `ask-bash` — спрашивать перед bash. */
export type ApprovalMode = "auto" | "ask-bash";

export function modeRules(mode: ApprovalMode): PermissionRule[] {
  return mode === "ask-bash"
    ? [{ permission: "bash", pattern: "*", action: "ask", source: "режим ask-bash" }]
    : [];
}

/** Защита служебных папок: последней, её не перекрывает ни одно правило. */
export function protectedRules(): PermissionRule[] {
  return PROTECTED_DIRS.flatMap((d) => [
    { permission: "edit" as const, pattern: d, action: "deny" as const, source: "защита" },
    { permission: "edit" as const, pattern: `${d}/*`, action: "deny" as const, source: "защита" },
  ]);
}

// ── файлы конфигурации ──────────────────────────────────────────────────────

export interface HarnessConfigFile {
  permission?: PermissionConfig;
  /** «Всегда» пользователя по папкам проектов (ключ — абсолютный путь). */
  projects?: Record<string, { permission?: PermissionConfig }>;
}

export const defaultHarnessHome = (env: NodeJS.ProcessEnv = process.env) =>
  env.HARNESS_HOME ?? join(homedir(), ".harness");

function readJson(path: string): HarnessConfigFile {
  if (!existsSync(path)) return {};
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return v && typeof v === "object" ? (v as HarnessConfigFile) : {};
  } catch {
    return {};
  }
}

export interface PermissionSourceOptions {
  /** Папка конфигурации харнесса; null — не читать глобальный файл (evals, тесты). */
  home?: string | null;
  mode?: ApprovalMode;
  /** Правила режима треда (build/plan, P2-07). */
  extra?: PermissionRule[];
}

/** Все правила для папки проекта в порядке силы. Файлы читаются заново при каждом вызове. */
export function loadRules(cwd: string, opts: PermissionSourceOptions = {}): PermissionRule[] {
  const home = opts.home === undefined ? defaultHarnessHome() : opts.home;
  const global = home ? readJson(join(home, "config.json")) : {};
  const project = readJson(join(cwd, ".harness", "config.json"));
  const projectRules = rulesFrom(project.permission, "проект").filter((r) => r.action !== "allow");
  return [
    ...modeRules(opts.mode ?? "auto"),
    ...rulesFrom(global.permission, "глобальные"),
    ...projectRules,
    ...rulesFrom(global.projects?.[resolve(cwd)]?.permission, "всегда"),
    ...(opts.extra ?? []),
    ...protectedRules(),
  ];
}

/** Сохранить «всегда» для папки в глобальный файл (атомарно: tmp + rename). */
export function saveAlways(home: string, cwd: string, permission: Permission, pattern: string): void {
  const path = join(home, "config.json");
  const cfg = readJson(path);
  const key = resolve(cwd);
  cfg.projects ??= {};
  const project = cfg.projects[key] ?? {};
  cfg.projects[key] = project;
  const perm: PermissionConfig = project.permission ?? {};
  project.permission = perm;
  const bucket = perm[permission] ?? {};
  perm[permission] = bucket;
  bucket[pattern] = "allow";
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

// ── вызов → значение для правил ─────────────────────────────────────────────

/**
 * Значение для сравнения: путь относительно папки (вне папки — абсолютный) или команда.
 * Для glob/grep/list_dir — путь поиска (по умолчанию — сама папка, «.»).
 */
export function permissionValue(call: ToolInvocation, cwd: string): string {
  const a = call.args;
  if (call.name === "bash") return String(a.command ?? "").trim();
  if (call.name === "todo") return "*";
  const raw = typeof a.path === "string" && a.path ? a.path : ".";
  const abs = resolve(cwd, raw);
  const root = resolve(cwd);
  if (abs === root) return ".";
  return abs.startsWith(root + sep) ? relative(root, abs) : abs;
}

/**
 * Шаблон для «всегда» по одобренному вызову. Простая команда — по программе (`python3 *`);
 * составная (`&&`, `;`, `|`, `$(…)`, обратные кавычки, перенаправления) — только она целиком:
 * одобрив `cd x && pytest`, пользователь не одобряет `cd x && rm -rf y`. Путь — точно он.
 */
export function alwaysPattern(permission: Permission, value: string): string {
  const exact = value.replace(/[*?]/g, "?");
  if (permission !== "bash") return exact;
  if (/[;&|`<>\n]|\$\(/.test(value)) return exact;
  return `${value.split(/\s+/)[0] ?? ""} *`;
}

export type PermissionCheck =
  { action: "allow" } | { action: "deny"; reason: string } | { action: "ask"; request: ApprovalAction };

/** Решение по вызову: правила + карточка для ask (rule = `<permission>:<шаблон для «всегда»>`). */
export function checkPermission(call: ToolInvocation, cwd: string, rules: PermissionRule[]): PermissionCheck {
  const permission = TOOL_PERMISSION[call.name];
  if (!permission) return { action: "allow" };
  const value = permissionValue(call, cwd);
  const v = evaluate(rules, permission, value);
  if (v.action === "allow") return { action: "allow" };
  const where = v.rule ? ` (правило ${v.rule.source}: ${v.rule.permission} «${v.rule.pattern}»)` : "";
  if (v.action === "deny") {
    return {
      action: "deny",
      reason: `Запрещено правилами${where}: ${call.name} ${value}. Не обходи запрет другим инструментом — выбери другой путь или спроси пользователя.`,
    };
  }
  const short = value.length > 120 ? `${value.slice(0, 120)}…` : value;
  return {
    action: "ask",
    request: {
      kind: permission === "bash" ? "command" : permission === "edit" ? "fileWrite" : "tool",
      summary: `${call.name}: ${short}`,
      detail: value,
      rule: `${permission}:${alwaysPattern(permission, value)}`,
    },
  };
}

/** `bash:python3 *` → { permission, pattern }. */
export function parseRuleKey(rule: string): { permission: Permission; pattern: string } | null {
  const i = rule.indexOf(":");
  if (i <= 0) return null;
  const permission = rule.slice(0, i);
  if (!PERMISSIONS.has(permission)) return null;
  return { permission: permission as Permission, pattern: rule.slice(i + 1) };
}
