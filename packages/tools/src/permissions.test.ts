import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  alwaysPattern,
  checkPermission,
  evaluate,
  loadRules,
  type PermissionRule,
  parseRuleKey,
  permissionValue,
  rulesFrom,
  saveAlways,
  wildcardMatch,
} from "./permissions.js";

const call = (name: string, args: Record<string, unknown>) => ({ callId: "c", name, args });
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "harness-perm-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("шаблоны", () => {
  it("* — любые символы, ? — один; хвост « *» совпадает и с голой командой", () => {
    expect(wildcardMatch("git *", "git status")).toBe(true);
    expect(wildcardMatch("git *", "git")).toBe(true);
    expect(wildcardMatch("git *", "gitk")).toBe(false);
    expect(wildcardMatch("src/*.ts", "src/a/b.ts")).toBe(true);
    expect(wildcardMatch("*.env", ".env")).toBe(true);
    expect(wildcardMatch("a?c", "abc")).toBe(true);
    expect(wildcardMatch("a.c", "abc")).toBe(false); // точка — буквально
    expect(wildcardMatch("rm -rf *", "rm -rf /\nls")).toBe(true); // перевод строки тоже «любой символ»
  });

  it("побеждает последнее совпавшее правило; ни одного — allow", () => {
    const rules = rulesFrom({ bash: { "*": "ask", "git *": "allow", "git push *": "deny" } }, "t");
    expect(evaluate(rules, "bash", "ls").action).toBe("ask");
    expect(evaluate(rules, "bash", "git status").action).toBe("allow");
    expect(evaluate(rules, "bash", "git push origin main").action).toBe("deny");
    expect(evaluate(rules, "edit", "a.txt").action).toBe("allow");
    // «*» как разрешение — для всех
    expect(evaluate(rulesFrom({ "*": { "*": "deny" } }, "t"), "read", "x").action).toBe("deny");
  });
});

describe("источники правил", () => {
  it("порядок: режим → глобальные → проект (только ask/deny) → всегда → защита", () => {
    const home = tmp();
    const proj = tmp();
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({ permission: { bash: { "npm *": "allow", "curl *": "allow" } } }),
    );
    mkdirSync(join(proj, ".harness"));
    writeFileSync(
      join(proj, ".harness", "config.json"),
      JSON.stringify({ permission: { bash: { "*": "allow", "curl *": "deny" }, edit: { "*.lock": "ask" } } }),
    );
    const rules = loadRules(proj, { home, mode: "ask-bash" });
    const v = (p: "bash" | "edit", s: string) => evaluate(rules, p, s);
    expect(v("bash", "ls").action).toBe("ask"); // allow из проекта проигнорирован
    expect(v("bash", "npm test").action).toBe("allow"); // глобальное разрешение
    expect(v("bash", "curl x").action).toBe("deny"); // проект может ужесточить
    expect(v("edit", "pnpm.lock").action).toBe("ask");
    expect(v("edit", ".git/config").action).toBe("deny"); // защита последней
    expect(v("edit", ".harness/config.json").action).toBe("deny");

    saveAlways(home, proj, "bash", "ls *");
    expect(evaluate(loadRules(proj, { home, mode: "ask-bash" }), "bash", "ls -la").action).toBe("allow");
    // «всегда» — только для своей папки
    expect(evaluate(loadRules(tmp(), { home, mode: "ask-bash" }), "bash", "ls").action).toBe("ask");
    const saved = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
    expect(saved.permission.bash["npm *"]).toBe("allow"); // прежние правила на месте
  });

  it("битый или отсутствующий файл — не ошибка; home: null — глобальный не читается", () => {
    const home = tmp();
    writeFileSync(join(home, "config.json"), "{ битый");
    expect(() => loadRules(tmp(), { home })).not.toThrow();
    expect(loadRules(tmp(), { home: null }).every((r) => r.source === "защита")).toBe(true);
  });
});

describe("вызов → решение", () => {
  const cwd = "/w/proj";
  const rules: PermissionRule[] = [
    ...rulesFrom({ bash: { "*": "ask", "git status*": "allow" }, edit: { "secrets/*": "deny" } }, "t"),
  ];

  it("значение: путь относительно папки, вне её — абсолютный; команда целиком", () => {
    expect(permissionValue(call("write_file", { path: "/w/proj/src/a.ts" }), cwd)).toBe("src/a.ts");
    expect(permissionValue(call("read_file", { path: "/etc/hosts" }), cwd)).toBe("/etc/hosts");
    expect(permissionValue(call("glob", { pattern: "*.ts" }), cwd)).toBe(".");
    expect(permissionValue(call("bash", { command: "  ls -la " }), cwd)).toBe("ls -la");
  });

  it("allow / deny с причиной / ask с карточкой и шаблоном для «всегда»", () => {
    expect(checkPermission(call("bash", { command: "git status -s" }), cwd, rules)).toEqual({
      action: "allow",
    });
    const deny = checkPermission(call("edit_file", { path: "/w/proj/secrets/k.txt" }), cwd, rules);
    expect(deny.action).toBe("deny");
    expect(deny.action === "deny" && deny.reason).toMatch(/secrets\/\*/);
    const ask = checkPermission(call("bash", { command: "python3 run.py" }), cwd, rules);
    expect(ask).toMatchObject({ action: "ask", request: { kind: "command", rule: "bash:python3 *" } });
  });

  it("«всегда»: простая команда — по программе, составная и путь — только точно", () => {
    expect(alwaysPattern("bash", "pytest -q")).toBe("pytest *");
    expect(alwaysPattern("bash", "cd x && rm -rf y")).toBe("cd x && rm -rf y");
    expect(alwaysPattern("bash", "echo $(id)")).toBe("echo $(id)");
    expect(alwaysPattern("edit", "src/*.ts")).toBe("src/?.ts"); // звёздочка в пути не становится шаблоном
    expect(parseRuleKey("bash:pytest *")).toEqual({ permission: "bash", pattern: "pytest *" });
    expect(parseRuleKey("nope:x")).toBeNull();
  });
});
