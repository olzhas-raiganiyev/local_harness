import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "./__tests__/fake.js";
import { prepare } from "./eval/tasks.js";

it("фикстура: dot-harness в рабочей папке становится .harness, остальное как есть", () => {
  const { dir, cleanup } = tempDir("harness-fix-");
  try {
    const skill = join(dir, "task", "fixture", "dot-harness", "skills", "a");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "навык");
    writeFileSync(join(dir, "task", "fixture", "in.txt"), "x");
    const ws = join(dir, "ws");
    prepare(join(dir, "task"), ws);
    expect(readFileSync(join(ws, ".harness", "skills", "a", "SKILL.md"), "utf8")).toBe("навык");
    expect(existsSync(join(ws, "dot-harness"))).toBe(false);
    expect(readFileSync(join(ws, "in.txt"), "utf8")).toBe("x");
  } finally {
    cleanup();
  }
});
