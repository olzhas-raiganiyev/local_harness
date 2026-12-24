import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildOf, ensureDaemon, readDaemon, staleDaemon } from "./daemon.js";

/** Подставной демон: пишет daemon.json, по SIGTERM убирает его и выходит. */
const FAKE = (tag: string, withBuild: boolean) => `// ${tag}
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
const file = process.env.HARNESS_HOME + "/daemon.json";
const build = createHash("sha256").update(readFileSync(process.argv[1])).digest("hex").slice(0, 16);
writeFileSync(file, JSON.stringify({ pid: process.pid, url: "${tag}", ticket: "t"${withBuild ? ", build" : ""} }));
process.on("SIGTERM", () => { rmSync(file, { force: true }); process.exit(0); });
setInterval(() => {}, 1000);
`;

let home: string;
let children: ChildProcess[];
const cli = (name: string, withBuild = true) => {
  const p = join(home, `${name}.mjs`);
  writeFileSync(p, FAKE(name, withBuild));
  return p;
};
const run = async (path: string) => {
  children.push(spawn(process.execPath, [path, "daemon"], { env: { ...process.env, HARNESS_HOME: home } }));
  await vi.waitFor(() => expect(readDaemon(home)).not.toBeNull(), { timeout: 5000 });
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "stale-"));
  children = [];
  vi.stubEnv("HARNESS_HOME", home);
});
afterEach(() => {
  const d = readDaemon(home) && staleDaemon(cli("чужой"), home);
  if (d) process.kill(d, "SIGTERM");
  for (const c of children) c.kill();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("демон другой версии (BUG-034)", () => {
  it("та же сборка — подключаемся без вопросов", async () => {
    const same = cli("same");
    await run(same);
    const ask = vi.fn(async () => true);
    expect((await ensureDaemon({ cli: same, node: process.execPath }, 5000, ask)).url).toBe("same");
    expect(ask).not.toHaveBeenCalled();
  });

  it("старая сборка без отпечатка: по согласию останавливается, запускается новая", async () => {
    await run(cli("old", false));
    const next = cli("next");
    expect((await ensureDaemon({ cli: next, node: process.execPath }, 5000, async () => true)).url).toBe(
      "next",
    );
    expect(staleDaemon(next, home)).toBeNull();
  });

  it("отказ: остаёмся на старой и больше не спрашиваем", async () => {
    await run(cli("old"));
    const launch = { cli: cli("next"), node: process.execPath };
    const ask = vi.fn(async () => false);
    expect((await ensureDaemon(launch, 5000, ask)).url).toBe("old");
    expect((await ensureDaemon(launch, 5000, ask)).url).toBe("old");
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("pid достался чужой программе — её не трогаем", () => {
    writeFileSync(join(home, "daemon.json"), JSON.stringify({ pid: process.pid, url: "u", ticket: "t" }));
    const next = cli("next");
    expect(buildOf(next)).toMatch(/^[0-9a-f]{16}$/);
    expect(staleDaemon(next, home)).toBeNull();
    expect(existsSync(join(home, "daemon.json"))).toBe(true);
  });
});
