import { parseArgs } from "node:util";
import {
  type ApprovalMode,
  type HarnessOptions,
  harnessHome,
  readDaemonInfo,
  startDaemon,
} from "@harness/core";
import { commonConfig, type Env, type Io, parsePositiveInt, UsageError } from "./config.js";

export const DAEMON_HELP = `harness daemon [опции]   — фоновый сервис для UI (JSON-RPC по WebSocket на 127.0.0.1)

  --port <n>                 порт (по умолчанию свободный)
  --approval <ask-bash|auto> спрашивать ли одобрение перед bash (по умолчанию ask-bash)
  --model <ключ>             модель (по умолчанию — загруженная в LM Studio)
  --base-url <url>           сервер модели (или HARNESS_BASE_URL, или baseUrl в config.json)
  --status                   показать, запущен ли демон

Адрес и одноразовый тикет — в $HARNESS_HOME/daemon.json (права 600).`;

export interface DaemonDeps {
  io: Io;
  env: Env;
  harness?: Partial<HarnessOptions>;
  /** Ждать сигнала остановки (по умолчанию SIGINT/SIGTERM). */
  waitForStop?: () => Promise<void>;
}

const signals = () =>
  new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });

export async function daemonCommand(argv: string[], deps: DaemonDeps): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      port: { type: "string" },
      approval: { type: "string" },
      model: { type: "string" },
      "base-url": { type: "string" },
      status: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    deps.io.out(`${DAEMON_HELP}\n`);
    return 0;
  }
  const home = harnessHome(deps.env as NodeJS.ProcessEnv);
  if (values.status) {
    const info = readDaemonInfo(home);
    deps.io.out(info ? `запущен: pid ${info.pid}, ${info.url}, модель ${info.model}\n` : "не запущен\n");
    return info ? 0 : 1;
  }
  const approval = values.approval ?? "ask-bash";
  if (approval !== "ask-bash" && approval !== "auto") throw new UsageError("--approval: ask-bash или auto");
  const port = values.port === undefined ? undefined : parsePositiveInt("port", values.port);
  const cfg = commonConfig(values, deps.env);
  const d = await startDaemon({
    home,
    baseUrl: cfg.baseUrl,
    ...(cfg.apiKey ? { apiKey: cfg.apiKey } : {}),
    ...(values.model ? { model: values.model } : {}),
    approval: approval as ApprovalMode,
    ...(port ? { port } : {}),
    ...(deps.harness ? { harness: deps.harness } : {}),
  });
  deps.io.err(
    `harnessd: ${d.info.url} · модель ${d.info.model} · одобрения ${approval} · pid ${d.info.pid}\n`,
  );
  await (deps.waitForStop ?? signals)();
  deps.io.err("harnessd: остановка…\n");
  await d.stop();
  return 0;
}
