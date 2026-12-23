#!/usr/bin/env node
import { HarnessConfigError } from "@harness/core";
import { processIo, UsageError } from "./config.js";
import { DAEMON_HELP, daemonCommand } from "./daemon.js";
import { DOCS_HELP, docsCommand } from "./docs.js";
import { EVAL_HELP, evalCommand } from "./eval.js";
import { versionInfo } from "./index.js";
import { MEMORY_HELP, memoryCommand } from "./memory.js";
import { RUN_HELP, runCommand } from "./run.js";

const HELP = `harness — локальный агентный харнесс

  harness run "<задача>"   выполнить задачу в текущей папке
  harness eval [маски…]    прогнать набор задач evals и оценить
  harness daemon           фоновый сервис для UI
  harness memory           память агента: показать, журнал, откат
  harness docs             чтение документов: установить, проверить
  harness --version

${RUN_HELP}

${EVAL_HELP}

${DAEMON_HELP}

${MEMORY_HELP}

${DOCS_HELP}`;

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const deps = { io: processIo, env: process.env, cwd: process.cwd() };
  switch (cmd) {
    case "--version":
    case "-v":
    case "version":
      processIo.out(`${versionInfo()}\n`);
      return 0;
    case "run":
      return runCommand(rest, {
        ...deps,
        onInterrupt: (handler) => {
          let count = 0;
          const listener = () => {
            count++;
            if (count > 1) process.exit(130);
            handler();
          };
          process.on("SIGINT", listener);
          return () => process.off("SIGINT", listener);
        },
      });
    case "eval":
      return evalCommand(rest, deps);
    case "memory":
      return memoryCommand(rest, deps);
    case "docs":
      return docsCommand(rest, deps);
    case "daemon":
      return daemonCommand(rest, deps);
    case undefined:
    case "help":
    case "--help":
    case "-h":
      processIo.out(`${HELP}\n`);
      return 0;
    default:
      processIo.err(`Неизвестная команда: ${cmd}. Справка: harness --help\n`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    if (
      e instanceof UsageError ||
      e instanceof HarnessConfigError ||
      (e as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")
    ) {
      processIo.err(`harness: ${(e as Error).message}\n`);
      process.exitCode = 2;
    } else {
      processIo.err(`harness: внутренняя ошибка: ${(e as Error).stack ?? String(e)}\n`);
      process.exitCode = 1;
    }
  },
);
