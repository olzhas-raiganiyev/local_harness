import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureDaemon, logTail } from "./daemon.js";

describe("ошибка запуска демона", () => {
  const saved = process.env.HARNESS_HOME;
  afterEach(() => {
    if (saved === undefined) delete process.env.HARNESS_HOME;
    else process.env.HARNESS_HOME = saved;
  });

  it("logTail: без пустых строк и повторов, не больше трёх последних", () => {
    expect(logTail("a\n\nb\na\nb\n")).toBe("a\nb");
    expect(logTail("1\n2\n3\n4\n")).toBe("2\n3\n4");
  });

  it("в ошибку попадает только вывод этого запуска, без прошлых попыток", async () => {
    const home = mkdtempSync(join(tmpdir(), "harness-dlog-"));
    process.env.HARNESS_HOME = home;
    writeFileSync(join(home, "daemon.log"), "старая ошибка 1\nстарая ошибка 2\n");
    const cli = join(home, "fail.mjs");
    writeFileSync(cli, 'console.error("harness: новая ошибка"); process.exit(2);\n');
    const err = await ensureDaemon({ cli, node: process.execPath }, 5000).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("Демон не запустился (код 2). harness: новая ошибка");
  });
});
