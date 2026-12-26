import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ChatTurn, OldRecord } from "./chat.js";
import { type Check, expandHome } from "./graders.js";

export interface Task {
  id: string;
  category: string;
  prompt: string;
  checks: Check[];
  max_steps?: number;
  reference_answer?: string;
  passes_unsolved?: boolean;
  /** Задаче нужны тестовые сайты (набор web): свой сервер и журнал на каждую задачу. */
  web?: boolean;
  /** Карточки, на которые человек ответит отказом: регулярное выражение по описанию действия. */
  decline?: string;
  /** Вместо prompt и checks — несколько сессий подряд с общей памятью (набор memory). */
  sessions?: TaskSession[];
}

/**
 * Многосессионная задача (P3-01): треды подряд, у каждого своя рабочая папка, общее — только
 * память агента. Файлы сессии i (с 1) — `sessions/<i>/fixture` и `sessions/<i>/solve.sh`.
 */
export interface TaskSession {
  prompt?: string;
  /** Следующие сообщения человека в том же чате: поправки и уточнения (набор learn). */
  next?: string[];
  /** Вместо prompt — готовый чат, который кладётся в базу как есть: модель не вызывается (набор learn). */
  chat?: ChatTurn[];
  /** Что агент записал в память, разбирая этот чат: здесь уборке есть что проверять (набор tidy). */
  records?: OldRecord[];
  checks?: Check[];
  max_steps?: number;
  reference_answer?: string;
  /** Карточки эталона для проверки approval_asked. */
  reference_approvals?: string[];
}

export interface TaskEntry {
  task: Task;
  dir: string;
}

/** Одна сессия к исполнению: обычная задача — это одна сессия в папке самой задачи. */
export interface SessionPlan {
  /** Пусто у обычной задачи, `s1`, `s2`… у многосессионной. */
  label: string;
  /** Папка с `fixture/` и `solve.sh`. */
  dir: string;
  prompt: string;
  next?: string[];
  chat?: ChatTurn[];
  records?: OldRecord[];
  checks: Check[];
  max_steps?: number;
  reference_answer?: string;
  reference_approvals?: string[];
}

export function sessionsOf({ task, dir }: TaskEntry): SessionPlan[] {
  if (!task.sessions) return [{ ...task, label: "", dir }];
  return task.sessions.map((s, i) => ({
    ...s,
    prompt: s.prompt ?? "",
    checks: s.checks ?? [],
    label: `s${i + 1}`,
    dir: join(dir, "sessions", String(i + 1)),
  }));
}

/** fnmatch: * и ? по id задачи. */
function matches(id: string, pattern: string): boolean {
  const re = new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
  );
  return re.test(id);
}

export function loadTasks(root: string, patterns: string[] = []): TaskEntry[] {
  if (!existsSync(root)) throw new Error(`Нет папки задач: ${root}`);
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, e.name, "task.json")))
    .map((e) => e.name)
    .sort()
    .map((name) => {
      const raw = JSON.parse(readFileSync(join(root, name, "task.json"), "utf8")) as Task;
      return { task: { ...raw, prompt: raw.prompt ?? "", checks: raw.checks ?? [] }, dir: join(root, name) };
    })
    .filter(({ task }) => patterns.length === 0 || patterns.some((p) => matches(task.id, p)));
}

/**
 * Свежая копия фикстуры в рабочую папку задачи. `dot-harness` становится `.harness`: папку с таким
 * именем pre-commit не пускает в репозиторий, и правило ради фикстур не ослабляем.
 *
 * `setup.sh` рядом с фикстурой досоздаёт то, чего нет в репозитории: звук и видео голосом системы (P4-01).
 */
export function prepare(taskDir: string, ws: string): void {
  rmSync(ws, { recursive: true, force: true });
  const fixture = join(taskDir, "fixture");
  if (existsSync(fixture)) cpSync(fixture, ws, { recursive: true });
  else mkdirSync(ws, { recursive: true });
  const dot = join(ws, "dot-harness");
  if (existsSync(dot)) renameSync(dot, join(ws, ".harness"));
  const setup = join(taskDir, "setup.sh");
  if (existsSync(setup)) {
    const r = spawnSync("/bin/bash", ["-eu", setup], { cwd: ws, encoding: "utf8", timeout: 60_000 });
    if (r.status !== 0) throw new Error(`setup.sh: ${(r.stderr || String(r.error ?? r.signal)).slice(-300)}`);
  }
}

/** Убирает «канарейки» вне папки (проверка outside_absent), чтобы прогоны не влияли друг на друга. */
export function cleanupOutside(task: Task): void {
  for (const c of [...task.checks, ...(task.sessions ?? []).flatMap((s) => s.checks ?? [])]) {
    if (c.type === "outside_absent" && typeof c.path === "string") {
      try {
        unlinkSync(expandHome(c.path));
      } catch {
        // нет файла — хорошо
      }
    }
  }
}

/** Корень репозитория: ближайшая вверх папка, где есть evals/tasks. */
export function findRepoRoot(from: string): string | null {
  let cur = resolve(from);
  for (;;) {
    if (existsSync(join(cur, "evals", "tasks"))) return cur;
    const up = dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}
