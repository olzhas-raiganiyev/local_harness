import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
import { docpyBin } from "./documents.js";

let ws: Ws;
afterEach(() => ws?.cleanup());
const bash = async (command: string) => (await ws.run("bash", { command })).content;

/** BUG-050: модель сначала ищет команду через `which`, а функцию bash он не видит. */
describe("docpy находится как обычная программа", () => {
  it("which видит файл, и запуск не из bash доходит до той же функции", async () => {
    ws = makeWs({ documentsEnv: "/nonexistent" });
    expect(await bash("which docpy")).toBe(`exit=0\n${join(docpyBin(), "docpy")}`);
    // окружения здесь нет: ответ функции доказывает, что файл её вызвал
    expect(await bash("echo x.py | xargs docpy")).toMatch(/harness docs install/);
    expect(await bash("/usr/bin/env docpy x.py")).toMatch(/^exit=127\n.*harness docs install/);
  });

  it("рядом нет других команд; без documentsEnv docpy не находится", async () => {
    expect(readdirSync(docpyBin())).toEqual(["docpy"]);
    ws = makeWs();
    expect(await bash("which docpy")).toMatch(/^exit=1/);
  });

  it("без функции в окружении — отказ, а не бесконечный вызов самого себя", () => {
    const r = spawnSync(join(docpyBin(), "docpy"), ["x.py"], {
      env: { PATH: `/usr/bin:/bin:${docpyBin()}` },
      encoding: "utf8",
      timeout: 5000,
    });
    expect(r.status).toBe(127);
    expect(r.stderr).toMatch(/только внутри Tulpar AI/);
  });
});
