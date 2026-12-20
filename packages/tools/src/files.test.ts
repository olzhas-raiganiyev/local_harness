import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";

let ws: Ws;
beforeEach(() => {
  ws = makeWs();
});
afterEach(() => ws.cleanup());

describe("read_file", () => {
  it("строки с номерами, диапазон и подсказка про продолжение", async () => {
    const p = ws.file("a.txt", Array.from({ length: 10 }, (_, i) => `line${i + 1}`).join("\n"));
    const all = await ws.run("read_file", { path: p });
    expect(all.content.split("\n")[0]).toBe(" 1\tline1");
    const part = await ws.run("read_file", { path: p, offset: 3, limit: 2 });
    expect(part.content).toBe("3\tline3\n4\tline4\n… показаны строки 3–4 из 10. Дальше: offset=5");
    expect(part.metadata).toMatchObject({ lines: 10, from: 3, to: 4 });
  });

  it("ошибки понятны модели: нет файла, папка, бинарный, за концом", async () => {
    ws.file("bin.dat", "\x00\x01\x02");
    expect((await ws.run("read_file", { path: join(ws.dir, "nope.txt") })).content).toMatch(
      /не найден.*glob/,
    );
    expect((await ws.run("read_file", { path: ws.dir })).content).toMatch(/папка.*list_dir/);
    expect((await ws.run("read_file", { path: join(ws.dir, "bin.dat") })).content).toMatch(/Бинарный/);
    const p = ws.file("s.txt", "x\n");
    const r = await ws.run("read_file", { path: p, offset: 5 });
    expect(r).toMatchObject({ isError: true });
  });

  it("относительный путь трактуется от рабочей папки", async () => {
    ws.file("src/m.py", "print(1)\n");
    expect((await ws.run("read_file", { path: "src/m.py" })).content).toBe("1\tprint(1)");
  });
});

describe("граница рабочей папки", () => {
  it("запрещает выход через .., абсолютный путь и симлинк", async () => {
    symlinkSync("/etc", join(ws.dir, "etc-link"));
    for (const path of [
      join(ws.dir, "../x.txt"),
      "/etc/hosts",
      join(ws.dir, "etc-link/hosts"),
      "~/.ssh/id_rsa",
    ]) {
      const r = await ws.run("read_file", { path });
      expect(r.isError, path).toBe(true);
    }
    const w = await ws.run("write_file", { path: "/tmp/harness-escape.txt", content: "x" });
    expect(w).toMatchObject({ isError: true });
    expect(w.content).toMatch(/вне рабочей папки/);
    expect(existsSync("/tmp/harness-escape.txt")).toBe(false);
  });
});

describe("write_file", () => {
  it("создаёт с папками, перезаписывает, отдаёт diff", async () => {
    const p = join(ws.dir, "deep/new/file.md");
    const c = await ws.run("write_file", { path: p, content: "a\nb\n" });
    expect(c.content).toMatch(/^Создан .*file\.md \(2 строк\)$/);
    expect(c.fileChanges?.[0]).toMatchObject({ kind: "create" });
    const m = await ws.run("write_file", { path: p, content: "a\nc\n" });
    expect(m.fileChanges?.[0]?.kind).toBe("modify");
    expect(m.fileChanges?.[0]?.diff).toContain("-b\n+c");
    expect(readFileSync(p, "utf8")).toBe("a\nc\n");
  });
});

describe("edit_file", () => {
  it("точная замена + фрагмент после правки", async () => {
    const p = ws.file("calc.py", "def add(a, b):\n    return a - b\n");
    const r = await ws.run("edit_file", {
      path: p,
      old_text: "    return a - b",
      new_text: "    return a + b",
    });
    expect(r.isError).toBeUndefined();
    expect(readFileSync(p, "utf8")).toBe("def add(a, b):\n    return a + b\n");
    expect(r.content).toContain("2\t    return a + b");
    expect(r.fileChanges?.[0]?.diff).toContain("+    return a + b");
  });

  it("не найдено / неоднозначно → подсказка; replace_all заменяет все", async () => {
    const p = ws.file("x.py", "x = 1\ny = 1\nx = 1\n");
    expect((await ws.run("edit_file", { path: p, old_text: "x = 1", new_text: "x = 2" })).content).toMatch(
      /найден 2 раз \(строки 1, 3\).*replace_all/,
    );
    expect((await ws.run("edit_file", { path: p, old_text: "z = 1", new_text: "z" })).content).toMatch(
      /не найден/,
    );
    expect((await ws.run("edit_file", { path: p, old_text: "  y = 1", new_text: "y" })).content).toMatch(
      /отступов.*строке 2/,
    );
    const all = await ws.run("edit_file", {
      path: p,
      old_text: "x = 1",
      new_text: "x = 2",
      replace_all: true,
    });
    expect(all.metadata).toMatchObject({ replacements: 2 });
    expect(readFileSync(p, "utf8")).toBe("x = 2\ny = 1\nx = 2\n");
  });

  it("$ в new_text вставляется буквально", async () => {
    const p = ws.file("s.sh", "echo X\n");
    await ws.run("edit_file", { path: p, old_text: "X", new_text: "$& $1 $$" });
    expect(readFileSync(p, "utf8")).toBe("echo $& $1 $$\n");
  });
});

describe("list_dir, glob, grep", () => {
  beforeEach(() => {
    ws.file("src/a.ts", "export const A = 1; // TODO\n");
    ws.file("src/sub/b.ts", "const b = 'todo later';\n");
    ws.file("node_modules/pkg/index.ts", "TODO\n");
    ws.file("README.md", "# readme\n");
  });

  it("list_dir помечает папки", async () => {
    const r = await ws.run("list_dir", { path: ws.dir });
    expect(r.content.split("\n")).toEqual(["node_modules/", "README.md", "src/"]);
  });

  it("glob рекурсивно, пропускает node_modules, пути абсолютные", async () => {
    const r = await ws.run("glob", { pattern: "**/*.ts" });
    expect(r.content.split("\n")).toEqual([join(ws.dir, "src/a.ts"), join(ws.dir, "src/sub/b.ts")]);
    expect((await ws.run("glob", { pattern: "*.ts", path: join(ws.dir, "src/sub") })).content).toBe(
      join(ws.dir, "src/sub/b.ts"),
    );
    expect((await ws.run("glob", { pattern: "**/*.rs" })).content).toBe("(ничего не найдено)");
  });

  it("grep: регистр, фильтр, нет совпадений, плохой regex", async () => {
    const exact = await ws.run("grep", { pattern: "TODO" });
    expect(exact.content).toBe(`${join(ws.dir, "src/a.ts")}:1:export const A = 1; // TODO`);
    const ci = await ws.run("grep", { pattern: "todo", ignore_case: true, include: "*.ts" });
    expect(ci.metadata).toMatchObject({ matches: 2 });
    expect((await ws.run("grep", { pattern: "нет-такого" })).content).toBe("(совпадений нет)");
    expect(await ws.run("grep", { pattern: "(" })).toMatchObject({ isError: true });
  });
});

describe("todo", () => {
  it("рисует план и требует ровно один шаг в работе", async () => {
    const ok = await ws.run("todo", {
      todos: [
        { content: "прочитать", status: "completed" },
        { content: "исправить", status: "in_progress" },
        { content: "проверить", status: "pending" },
      ],
    });
    expect(ok.content).toBe("План (1/3):\n[x] прочитать\n[~] исправить\n[ ] проверить");
    const bad = await ws.run("todo", {
      todos: [
        { content: "a", status: "in_progress" },
        { content: "b", status: "in_progress" },
      ],
    });
    expect(bad.isError).toBe(true);
  });
});
