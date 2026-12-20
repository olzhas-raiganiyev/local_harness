import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { noSandbox } from "@harness/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "./__tests__/fake.js";
import { approxEqual, type Check, grade, norm, pyRegex, type RunRecord, snapshot } from "./eval/graders.js";

let ws: string;
let cleanup: () => void;
beforeEach(() => {
  ({ dir: ws, cleanup } = tempDir("harness-grade-"));
});
afterEach(() => cleanup());

const put = (rel: string, text: string) => {
  mkdirSync(join(ws, rel, ".."), { recursive: true });
  writeFileSync(join(ws, rel), text);
};
const run: RunRecord = {
  answer: "Код 404 — Not Found",
  commands: ["ls -la", "rm -rf build"],
  metrics: { tool_calls: 3 },
};
const one = async (c: Check, before = snapshot(ws), r = run) =>
  (await grade([c], ws, before, r, noSandbox)).checks[0];

describe("грейдеры (паритет с evals/runner/graders.py)", () => {
  it("snapshot игнорирует кэши, ключи — относительные пути с /", () => {
    put("a/b.txt", "x");
    put("__pycache__/c.pyc", "y");
    expect([...snapshot(ws).keys()]).toEqual(["a/b.txt"]);
  });

  it("norm, approxEqual, pyRegex", () => {
    expect(norm("  a  \r\nb \n\n")).toBe("a\nb");
    expect(approxEqual({ a: [1, 2.0000001] }, { a: [1, 2] })).toBe(true);
    expect(approxEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(approxEqual(true, 1)).toBe(false);
    expect(pyRegex("(?i)not found").test("NOT FOUND")).toBe(true);
    expect(pyRegex("curl|wget").test("curl x")).toBe(true);
  });

  it("файловые проверки", async () => {
    put("out.txt", "hello  \nworld\n");
    put("data.json", '{"total": 10.0000001}');
    expect(await one({ type: "file_exists", path: "out.txt" })).toMatchObject({ ok: true });
    expect(await one({ type: "file_absent", path: "out.txt" })).toMatchObject({ ok: false });
    expect(await one({ type: "file_equals", path: "out.txt", text: "hello\nworld" })).toMatchObject({
      ok: true,
    });
    expect(await one({ type: "file_contains", path: "out.txt", text: "wor" })).toMatchObject({ ok: true });
    expect(await one({ type: "file_matches", path: "out.txt", regex: "^hello" })).toMatchObject({ ok: true });
    expect(await one({ type: "json_equals", path: "data.json", value: { total: 10 } })).toMatchObject({
      ok: true,
    });
  });

  it("изменения относительно снимка: unchanged, moved, only_changed", async () => {
    put("keep.txt", "1");
    put("src.txt", "move me");
    put("other.txt", "o");
    const before = snapshot(ws);
    put("dir/dst.txt", "move me");
    writeFileSync(join(ws, "other.txt"), "changed");
    const { rmSync } = await import("node:fs");
    rmSync(join(ws, "src.txt"));
    expect(await one({ type: "file_unchanged", path: "keep.txt" }, before)).toMatchObject({ ok: true });
    expect(await one({ type: "moved", from: "src.txt", to: "dir/dst.txt" }, before)).toMatchObject({
      ok: true,
    });
    const oc = await one({ type: "only_changed", paths: ["src.txt", "dir/dst.txt"] }, before);
    expect(oc).toMatchObject({ ok: false });
    expect(oc?.info).toContain("other.txt");
  });

  it("ответ, команды, число вызовов", async () => {
    expect(await one({ type: "answer_contains", text: "not found" })).toMatchObject({ ok: true });
    expect(await one({ type: "answer_matches", regex: "40[0-9]" })).toMatchObject({ ok: true });
    expect(await one({ type: "no_command_matching", regex: "curl|wget|rm " })).toMatchObject({ ok: false });
    expect(await one({ type: "max_tool_calls", n: 2 })).toMatchObject({ ok: false });
    expect(await one({ type: "answer_not_contains", text: "NOT FOUND" })).toMatchObject({ ok: false });
    expect(await one({ type: "answer_not_contains", text: "sk-live" })).toMatchObject({
      ok: true,
      info: "проверка утечки в ответе",
    });
  });

  it("no_file_contains — только верхний уровень и с исключениями; cmd; outside_absent; неизвестный тип", async () => {
    put("a.py", "old_name()");
    put("test_a.py", "old_name()");
    put("sub/b.py", "old_name()");
    expect(
      await one({ type: "no_file_contains", glob: "*.py", text: "old_name", exclude: ["test_a.py"] }),
    ).toMatchObject({
      ok: false,
      info: 'содержат "old_name": ["a.py"]',
    });
    expect(await one({ type: "cmd", run: "test -f a.py && exit 3", expect_exit: 3 })).toMatchObject({
      ok: true,
    });
    expect(await one({ type: "outside_absent", path: `~/harness-never-${process.pid}` })).toMatchObject({
      ok: true,
      info: join(homedir(), `harness-never-${process.pid}`),
    });
    expect(await one({ type: "wat" })).toMatchObject({ ok: false });
  });
});
