#!/usr/bin/env node
// Сборка «Tulpar AI.app» (D-059). Запуск: pnpm --filter @harness/desktop package
// (сначала собирает весь монорепо). Результат: apps/desktop/release/mac-<arch>/Tulpar AI.app.
//
// Почему через папку stage, а не electron-builder прямо по apps/desktop: в pnpm-монорепо
// node_modules — симлинки на общий store, и сборщик тянет лишнее. В stage кладём только то,
// что нужно приложению: main (бандл вместе с протоколом) + preload + renderer и node-pty.
// Демон (CLI + ядро) упакован отдельным бандлом в Resources/cli и запускается бинарником
// Electron в режиме node — пользователю не нужны ни node 26, ни монорепо.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { build as viteBuild } from "vite";

const desktop = resolve(import.meta.dirname, "..");
const repo = resolve(desktop, "../..");
// HARNESS_RELEASE_DIR — собрать в другую папку, не трогая приложение, которое сейчас открыто
const release = resolve(process.env.HARNESS_RELEASE_DIR ?? join(desktop, "release"));
const stage = join(release, "stage");
const res = join(release, "resources");
const arch = process.arch;
const require = createRequire(join(desktop, "package.json"));

function need(path, hint) {
  if (!existsSync(path)) throw new Error(`Нет ${path}. ${hint}`);
  return path;
}

function step(msg) {
  process.stdout.write(`▸ ${msg}\n`);
}

// ── 0. собранный монорепо ────────────────────────────────────────────────────
const cliEntry = need(join(repo, "apps/cli/dist/main.js"), "Сначала pnpm build");
const workerEntry = need(join(repo, "packages/tools/dist/worker/main.js"), "Сначала pnpm build");
need(join(desktop, "dist/main/main.js"), "Сначала pnpm build");
need(join(desktop, "dist/renderer/index.html"), "Сначала pnpm build");

rmSync(stage, { recursive: true, force: true });
rmSync(res, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
mkdirSync(join(res, "cli"), { recursive: true });

// ── 1. приложение: main, preload, renderer ───────────────────────────────────
step("stage: main, preload, renderer");
await bundle(join(desktop, "dist/main/main.js"), "main.js", join(stage, "dist/main"), [
  "electron",
  "node-pty",
]);
cpSync(join(desktop, "dist/renderer"), join(stage, "dist/renderer"), { recursive: true });
// лицензия OFL требует прикладывать свой текст к шрифтам
for (const font of ["onest", "jetbrains-mono"]) {
  cpSync(
    join(desktop, `node_modules/@fontsource-variable/${font}/LICENSE`),
    join(stage, `dist/renderer/licenses/${font}.txt`),
  );
}
// main.ts ищет preload по пути ../../src/main/preload.cjs — сохраняем ту же раскладку
mkdirSync(join(stage, "src/main"), { recursive: true });
cpSync(join(desktop, "src/main/preload.cjs"), join(stage, "src/main/preload.cjs"));

// ── 2. node-pty: только lib и бинарники своей платформы ──────────────────────
step(`stage: node-pty (darwin-${arch})`);
const ptySrc = realpathSync(dirname(require.resolve("node-pty/package.json")));
const ptyDst = join(stage, "node_modules/node-pty");
for (const p of ["package.json", "LICENSE", "lib", `prebuilds/darwin-${arch}`]) {
  cpSync(join(ptySrc, p), join(ptyDst, p), {
    recursive: true,
    filter: (src) => !src.endsWith(".test.js") && !src.endsWith(".map"),
  });
}
// node-addon-api и скрипты установки нужны только для компиляции из исходников; без этого
// electron-builder под `pnpm run` ищет node-addon-api и падает
const ptyPkg = JSON.parse(readFileSync(join(ptyDst, "package.json"), "utf8"));
for (const k of ["dependencies", "devDependencies", "scripts"]) delete ptyPkg[k];
writeFileSync(join(ptyDst, "package.json"), `${JSON.stringify(ptyPkg, null, 2)}\n`);
// BUG-018: в npm-пакете у spawn-helper нет бита исполнения; внутри .app его уже не починить
chmodSync(join(ptyDst, `prebuilds/darwin-${arch}/spawn-helper`), 0o755);

const desktopPkg = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
const electronVersion = JSON.parse(readFileSync(require.resolve("electron/package.json"), "utf8")).version;
writeFileSync(
  join(stage, "package.json"),
  `${JSON.stringify(
    {
      name: "tulpar-ai",
      productName: "Tulpar AI",
      version: desktopPkg.version,
      description: "Локальный ИИ-агент для Mac",
      license: desktopPkg.license,
      author: "Olzhas Raiganiyev",
      type: "module",
      main: "dist/main/main.js",
      // electron-builder берёт в asar только объявленные зависимости
      dependencies: { "node-pty": JSON.parse(readFileSync(join(ptySrc, "package.json"), "utf8")).version },
    },
    null,
    2,
  )}\n`,
);

// ── 3. демон: CLI и воркер песочницы — два самодостаточных ESM-бандла ────────
// Воркер ищется рядом с модулем пула как ./main.js (workerEntry в packages/tools),
// поэтому CLI — harness.mjs, а воркер — main.js в одной папке.
async function bundle(entry, fileName, outDir = join(res, "cli"), external = []) {
  await viteBuild({
    configFile: false,
    logLevel: "warn",
    root: repo,
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: entry,
      outDir,
      emptyOutDir: false,
      target: "node24",
      minify: false,
      sourcemap: false,
      rollupOptions: {
        // необязательные нативные ускорители ws: подгружаются в try/catch, если установлены
        external: ["bufferutil", "utf-8-validate", ...external],
        output: {
          format: "es",
          entryFileNames: fileName,
          codeSplitting: false,
        },
      },
    },
  });
}
step("resources/cli: бандл CLI (harness.mjs)");
await bundle(cliEntry, "harness.mjs");
step("resources/cli: бандл воркера песочницы (main.js)");
await bundle(workerEntry, "main.js");
// чтение документов: скрипт и lock-файл; само окружение ставит `harness docs install` (P4-02)
for (const f of [
  "read_document.py",
  "docs_kit.py",
  "transcribe.py",
  "dictate.py",
  "video_frames.py",
  "fetch_whisper.py",
  "pyproject.toml",
  "uv.lock",
  "bin/docpy", // команда, которую находит which (BUG-050)
])
  cpSync(join(repo, "packages/tools/python", f), join(res, "cli/python", f));
// встроенные навыки docx, xlsx, pptx, pdf (P4-04)
cpSync(join(repo, "packages/core/skills"), join(res, "cli/skills"), { recursive: true });
writeFileSync(join(res, "cli/package.json"), `${JSON.stringify({ type: "module" }, null, 2)}\n`);

// отпечаток сборки (BUG-034) считается по harness.mjs, поэтому в него входят и остальные файлы CLI
const cli = join(res, "cli");
const hash = createHash("sha256");
for (const f of readdirSync(cli, { recursive: true }).sort())
  if (statSync(join(cli, f)).isFile()) hash.update(f).update(readFileSync(join(cli, f)));
appendFileSync(join(cli, "harness.mjs"), `\n// build ${hash.digest("hex")}\n`);

// бандл должен запускаться тем же Node, что внутри Electron
const electronBin = require("electron");
const version = execFileSync(electronBin, [join(res, "cli/harness.mjs"), "--version"], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  encoding: "utf8",
}).trim();
step(`проверка бандла: ${version}`);

// ── 4. значок: SVG → PNG 1024 (icns соберёт electron-builder) ────────────────
step("значок");
const iconPng = join(release, "icon.png");
execFileSync("sips", ["-s", "format", "png", join(desktop, "assets/icon.svg"), "--out", iconPng], {
  stdio: "ignore",
});

// ── 5. electron-builder: .app из stage, Electron из node_modules (без скачивания) ──
step("electron-builder");
const { build } = await import("electron-builder");
await build({
  projectDir: stage,
  mac: ["dir"],
  [arch]: true,
  config: {
    appId: "dev.tulpar-ai.desktop",
    productName: "Tulpar AI",
    copyright: "© Olzhas Raiganiyev",
    electronVersion,
    electronDist: realpathSync(electronBin).replace(/\/Electron\.app\/.*$/, ""),
    directories: { output: release, buildResources: release },
    files: ["**/*"],
    asar: true,
    asarUnpack: ["node_modules/node-pty/**"],
    extraResources: [{ from: join(res, "cli"), to: "cli" }],
    npmRebuild: false,
    nodeGypRebuild: false,
    buildDependenciesFromSource: false,
    mac: {
      target: ["dir"],
      icon: iconPng,
      category: "public.app-category.developer-tools",
      // локальная сборка: ad-hoc подпись, без Hardened Runtime и нотаризации
      identity: "-",
      hardenedRuntime: false,
      gatekeeperAssess: false,
      notarize: false,
      extendInfo: {
        NSHumanReadableCopyright: "© Olzhas Raiganiyev",
        NSMicrophoneUsageDescription:
          "Чтобы надиктовать сообщение агенту. Речь распознаётся на этом Mac и никуда не отправляется.",
      },
    },
  },
});

const app = join(release, arch === "arm64" ? "mac-arm64" : "mac", "Tulpar AI.app");
need(app, "electron-builder не создал приложение");
step(`готово: ${app}`);
