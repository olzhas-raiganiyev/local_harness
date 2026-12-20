import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
import { CORE_TOOL_NAMES, createToolHost } from "./host.js";
import { truncateToFit } from "./truncate.js";

let ws: Ws | undefined;
afterEach(() => ws?.cleanup());

describe("createToolHost", () => {
  it("8 инструментов в фиксированном порядке, у каждого пример и чистая схема", () => {
    const schemas = createToolHost().schemas();
    expect(schemas.map((s) => s.name)).toEqual([
      "read_file",
      "write_file",
      "edit_file",
      "list_dir",
      "glob",
      "grep",
      "bash",
      "todo",
    ]);
    expect(CORE_TOOL_NAMES).toHaveLength(8);
    for (const s of schemas) {
      expect(s.description, s.name).toMatch(/Пример: \{/);
      expect(s.parameters.type).toBe("object");
      expect(JSON.stringify(s.parameters)).not.toMatch(/\$schema|9007199254740991/);
    }
    const read = schemas[0]?.parameters as { required: string[] };
    expect(read.required).toEqual(["path"]);
  });

  it("enabled оставляет подмножество, порядок прежний", () => {
    expect(
      createToolHost({ enabled: ["bash", "read_file"] })
        .schemas()
        .map((s) => s.name),
    ).toEqual(["read_file", "bash"]);
  });

  it("неверные аргументы → ошибка с примером; лишние поля запрещены", async () => {
    ws = makeWs();
    const r = await ws.run("read_file", { path: 5 });
    expect(r).toMatchObject({ isError: true });
    expect(r.content).toMatch(/Неверные аргументы read_file — path: .*Пример: \{"path"/);
    expect((await ws.run("read_file", { path: "/x", bogus: 1 })).isError).toBe(true);
    expect((await ws.run("nope", {})).content).toMatch(/Нет инструмента «nope»/);
  });

  it("длинный вывод: голова + хвост в пределах лимита, полный текст — в файл, его можно прочитать", async () => {
    const spill = mkdtempSync(join(tmpdir(), "harness-spill-"));
    try {
      ws = makeWs({ outputLimit: 600, spillDir: spill });
      const big = Array.from({ length: 400 }, (_, i) => `row ${i}`).join("\n");
      ws.file("big.txt", big);
      const r = await ws.run("bash", { command: "cat big.txt" });
      expect(r.content.length).toBeLessThanOrEqual(600);
      const m = r.content.match(/полный вывод: (\S+)/);
      expect(m).not.toBeNull();
      const file = m?.[1] ?? "";
      expect(readFileSync(file, "utf8")).toContain("row 399");
      const back = await ws.run("read_file", { path: file, offset: 400, limit: 5 });
      expect(back.content).toContain("row 398");
    } finally {
      rmSync(spill, { recursive: true, force: true });
    }
  });

  it("approval прокидывается в хост", () => {
    const host = createToolHost({ approval: () => ({ kind: "command", summary: "x" }) });
    expect(host.approval).toBeTypeOf("function");
    expect(createToolHost().approval).toBeUndefined();
  });
});

describe("truncateToFit", () => {
  it("никогда не длиннее лимита, хвостовая подсказка сохраняется", () => {
    const text = "a".repeat(5000) + "b".repeat(5000);
    for (const limit of [120, 500, 4000]) {
      const out = truncateToFit(text, limit, "\n[хвост]");
      expect(out.length).toBeLessThanOrEqual(limit);
      expect(out.endsWith("[хвост]")).toBe(true);
      expect(out.startsWith("a")).toBe(true);
    }
    expect(truncateToFit("short", 100, "!")).toBe("short!");
  });
});
