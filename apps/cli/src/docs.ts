import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { parseArgs } from "node:util";
import {
  documentsEnvState,
  documentsProject,
  ENV_MARK,
  type EnvState,
  envPython,
  harnessHome,
  lockHash,
} from "@harness/core";
import { type Env, type Io, UsageError } from "./config.js";

export const DOCS_HELP = `harness docs [команда]   — чтение и создание PDF, Word, Excel и PowerPoint

  harness docs            установлено ли
  harness docs install    установить или обновить окружение Python в $HARNESS_HOME/python
                          (около 60 МБ с pypi.org; нужен uv, при необходимости он скачает Python 3.12)`;

const STATES: Record<EnvState, string> = {
  ready: "Чтение документов установлено",
  outdated: "Чтение документов устарело, обнови: harness docs install",
  missing: "Чтение документов не установлено: harness docs install",
};

/** uv из PATH или обычных мест: у приложения из Dock PATH короткий. */
export function findUv(env: Env, exists: (p: string) => boolean = existsSync): string | null {
  const home = env.HOME ?? homedir();
  const dirs = [
    ...(env.PATH ?? "").split(delimiter),
    join(home, ".local/bin"),
    join(home, ".cargo/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  return (
    dirs
      .filter(Boolean)
      .map((d) => join(d, "uv"))
      .find(exists) ?? null
  );
}

export interface DocsDeps {
  io: Io;
  env: Env;
  /** Подмена запуска uv (тесты). */
  exec?: (file: string, args: string[], env: Env) => Promise<number>;
}

const execInherit = (file: string, args: string[], env: Env) =>
  new Promise<number>((resolve, reject) => {
    const child = spawn(file, args, { stdio: "inherit", env: env as NodeJS.ProcessEnv });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });

export async function docsCommand(argv: string[], deps: DocsDeps): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { help: { type: "boolean", short: "h" } },
  });
  const { io, env } = deps;
  if (values.help) {
    io.out(`${DOCS_HELP}\n`);
    return 0;
  }
  const [cmd = "status", ...extra] = positionals;
  if (extra.length || !["status", "install"].includes(cmd))
    throw new UsageError(`Неизвестная команда docs ${positionals.join(" ")}`);
  const dir = join(harnessHome(env as NodeJS.ProcessEnv), "python");
  if (cmd === "status") {
    const state = documentsEnvState(dir);
    io.out(`${STATES[state]} (${dir})\n`);
    return state === "ready" ? 0 : 1;
  }
  const uv = findUv(env);
  if (!uv) {
    io.err("Нужен uv: установи его командой `brew install uv` и повтори harness docs install.\n");
    return 1;
  }
  const project = documentsProject();
  const code = await (deps.exec ?? execInherit)(
    uv,
    // только закреплённые версии из uv.lock с проверкой хэшей; папку приложения не трогаем
    ["sync", "--frozen", "--no-dev", "--project", project],
    { ...env, UV_PROJECT_ENVIRONMENT: dir, VIRTUAL_ENV: undefined },
  );
  if (code !== 0 || !existsSync(envPython(dir))) {
    io.err(`Не удалось установить: uv завершился с кодом ${code}.\n`);
    return 1;
  }
  writeFileSync(join(dir, ENV_MARK), `${lockHash(project)}\n`);
  io.out(`${STATES.ready} (${dir})\n`);
  return 0;
}
