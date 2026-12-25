import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_NAME } from "@harness/protocol";
import { expect, it } from "vitest";
import { keepSettings } from "./settings.js";

const file = "Local Storage/leveldb/000003.log";
function home(...apps: [name: string, value: string][]) {
  const dir = mkdtempSync(join(tmpdir(), "harness-settings-"));
  for (const [name, value] of apps) {
    mkdirSync(join(dir, name, "Local Storage/leveldb"), { recursive: true });
    writeFileSync(join(dir, name, file), value);
  }
  return dir;
}
const read = (...p: string[]) => readFileSync(join(...p), "utf8");

it("после переименования настройки окна берутся из старой папки, старая остаётся", () => {
  const dir = home(["Local Harness", "тёмная тема"]);
  keepSettings(dir, join(dir, APP_NAME));
  expect(read(dir, APP_NAME, file)).toBe("тёмная тема");
  expect(read(dir, "Local Harness", file)).toBe("тёмная тема");
  rmSync(dir, { recursive: true });
});

it("второй раз не переносит и не трогает чужую папку", () => {
  const dir = home(["Local Harness", "старое"], [APP_NAME, "новое"]);
  keepSettings(dir, join(dir, APP_NAME));
  expect(read(dir, APP_NAME, file)).toBe("новое");
  keepSettings(dir, join(dir, "проверка"));
  expect(existsSync(join(dir, "проверка"))).toBe(false);
  rmSync(dir, { recursive: true });
});
