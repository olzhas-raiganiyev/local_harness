import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverInstructions, environmentContext, findGitRoot } from "./instructions.js";

// BUG-019: папки задач eval лежат внутри репозитория харнесса — его AGENTS.md и git не должны в них попадать.
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repoWithRuns() {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "harness-ceil-")));
  dirs.push(repo);
  mkdirSync(join(repo, ".git"));
  writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(repo, "AGENTS.md"), "правила харнесса");
  const runs = join(repo, "evals", "runs", "20261221");
  const ws = join(runs, "task", "ws");
  mkdirSync(ws, { recursive: true });
  return { repo, runs, ws };
}

describe("потолок поиска инструкций (BUG-019)", () => {
  it("без потолка задача видит AGENTS.md и git репозитория выше — так было", () => {
    const { repo, ws } = repoWithRuns();
    expect(discoverInstructions(ws, { global: null }).map((f) => f.path)).toEqual([join(repo, "AGENTS.md")]);
    expect(findGitRoot(ws)).toBe(repo);
  });

  it("с потолком: ни AGENTS.md, ни git выше него; окружение — «не репозиторий»", () => {
    const { runs, ws } = repoWithRuns();
    expect(discoverInstructions(ws, { global: null, ceiling: runs })).toEqual([]);
    expect(findGitRoot(ws, runs)).toBeNull();
    expect(environmentContext(ws, new Date(), runs)).toContain("Git: не репозиторий");
  });

  it("свой AGENTS.md и свой git задачи под потолком по-прежнему находятся", () => {
    const { runs, ws } = repoWithRuns();
    writeFileSync(join(ws, "AGENTS.md"), "правила задачи");
    mkdirSync(join(ws, ".git"));
    expect(discoverInstructions(ws, { global: null, ceiling: runs }).map((f) => f.content)).toEqual([
      "правила задачи",
    ]);
    expect(findGitRoot(ws, runs)).toBe(ws);
  });

  it("папку вне потолка потолок не ограничивает", () => {
    const { repo, ws } = repoWithRuns();
    const other = realpathSync(mkdtempSync(join(tmpdir(), "harness-other-")));
    dirs.push(other);
    expect(findGitRoot(ws, other)).toBe(repo);
  });
});
