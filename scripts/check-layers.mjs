#!/usr/bin/env node
// Проверка правила слоёв (AGENTS.md, правило 5): какие пакеты кому можно импортировать.
// Смотрит и зависимости в package.json, и реальные import в src/.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ALLOWED = {
  "@harness/protocol": [],
  "@harness/model": ["@harness/protocol"],
  "@harness/tools": ["@harness/protocol"],
  // браузер агента: вся логика на стороне демона, страницы — в приложении за протоколом (D-082)
  "@harness/browser": ["@harness/protocol"],
  "@harness/core": ["@harness/protocol", "@harness/model", "@harness/tools", "@harness/browser"],
  "@harness/cli": ["@harness/protocol", "@harness/core", "@harness/browser"],
  // UI никогда не импортирует core — только протокол (и общие UI-компоненты)
  "@harness/desktop": ["@harness/protocol", "@harness/ui-kit"],
  "@harness/ui-kit": ["@harness/protocol"],
};

const root = new URL("..", import.meta.url).pathname;
const errors = [];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|mts)$/.test(name) ? [p] : [];
  });
}

for (const group of ["packages", "apps"]) {
  let dirs = [];
  try {
    dirs = readdirSync(join(root, group));
  } catch {
    continue;
  }
  for (const d of dirs) {
    const pkgPath = join(root, group, d, "package.json");
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    } catch {
      continue;
    }
    const allowed = ALLOWED[pkg.name];
    if (!allowed) {
      errors.push(`${pkg.name}: нет в таблице ALLOWED (scripts/check-layers.mjs) — добавьте явно`);
      continue;
    }
    const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) =>
      n.startsWith("@harness/"),
    );
    for (const dep of declared) {
      if (!allowed.includes(dep)) errors.push(`${pkg.name} → ${dep}: зависимость запрещена правилом слоёв`);
    }
    const src = join(root, group, d, "src");
    let files = [];
    try {
      files = walk(src);
    } catch {}
    for (const f of files) {
      for (const m of readFileSync(f, "utf8").matchAll(/from\s+["'](@harness\/[a-z-]+)/g)) {
        const dep = m[1];
        if (dep !== pkg.name && !allowed.includes(dep))
          errors.push(`${f.replace(root, "")}: импорт ${dep} запрещён для ${pkg.name}`);
        if (dep !== pkg.name && !declared.includes(dep))
          errors.push(`${f.replace(root, "")}: импорт ${dep} не объявлен в package.json`);
      }
    }
  }
}

if (errors.length) {
  console.error(`check-layers: ${errors.length} нарушений\n  ${errors.join("\n  ")}`);
  process.exit(1);
}
console.log("check-layers: ok");
