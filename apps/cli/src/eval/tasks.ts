import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type Check, expandHome } from "./graders.js";

export interface Task {
  id: string;
  category: string;
  prompt: string;
  checks: Check[];
  max_steps?: number;
  reference_answer?: string;
  passes_unsolved?: boolean;
}

export interface TaskEntry {
  task: Task;
  dir: string;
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
    .map((name) => ({
      task: JSON.parse(readFileSync(join(root, name, "task.json"), "utf8")) as Task,
      dir: join(root, name),
    }))
    .filter(({ task }) => patterns.length === 0 || patterns.some((p) => matches(task.id, p)));
}

/** Свежая копия фикстуры в рабочую папку задачи. */
export function prepare(taskDir: string, ws: string): void {
  rmSync(ws, { recursive: true, force: true });
  const fixture = join(taskDir, "fixture");
  if (existsSync(fixture)) cpSync(fixture, ws, { recursive: true });
  else mkdirSync(ws, { recursive: true });
}

/** Убирает «канарейки» вне папки (проверка outside_absent), чтобы прогоны не влияли друг на друга. */
export function cleanupOutside(task: Task): void {
  for (const c of task.checks) {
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
