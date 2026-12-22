import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commonConfig, DEFAULT_BASE_URL } from "./config.js";

/** D-059: приложение из Dock не видит переменных терминала — адрес модели берётся из config.json. */
function home(config?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-cfg-"));
  if (config !== undefined) writeFileSync(join(dir, "config.json"), config);
  return dir;
}

describe("commonConfig: baseUrl", () => {
  it("берёт baseUrl из $HARNESS_HOME/config.json, срезая хвостовой /", () => {
    const env = { HARNESS_HOME: home(JSON.stringify({ baseUrl: "http://localhost:1235/v1/" })) };
    expect(commonConfig({}, env).baseUrl).toBe("http://localhost:1235/v1");
  });

  it("флаг и HARNESS_BASE_URL сильнее файла", () => {
    const h = home(JSON.stringify({ baseUrl: "http://localhost:1235/v1" }));
    const env = { HARNESS_HOME: h, HARNESS_BASE_URL: "http://env:1/v1" };
    expect(commonConfig({}, env).baseUrl).toBe("http://env:1/v1");
    expect(commonConfig({ "base-url": "http://flag:2/v1" }, env).baseUrl).toBe("http://flag:2/v1");
  });

  it("нет файла, битый JSON или не строка — адрес по умолчанию", () => {
    for (const cfg of [
      undefined,
      "{не json",
      JSON.stringify({ baseUrl: 1235 }),
      JSON.stringify({ baseUrl: " " }),
    ]) {
      expect(commonConfig({}, { HARNESS_HOME: home(cfg) }).baseUrl).toBe(DEFAULT_BASE_URL);
    }
  });

  it("правила разрешений в том же файле не мешают", () => {
    const cfg = { baseUrl: "http://localhost:1235/v1", permission: { bash: { "git *": "allow" } } };
    expect(commonConfig({}, { HARNESS_HOME: home(JSON.stringify(cfg)) }).baseUrl).toBe(
      "http://localhost:1235/v1",
    );
  });
});
