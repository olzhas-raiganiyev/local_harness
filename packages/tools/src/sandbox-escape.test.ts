import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCommand } from "./exec.js";
import { seatbeltProfile, seatbeltSandbox, seatbeltWorkerProfile } from "./sandbox.js";

const mac = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("профили закрывают запуск программ вне песочницы (BUG-057)", () => {
  it("запреты есть у bash и у воркера, секреты остаются последними", () => {
    for (const p of [
      seatbeltProfile("/w", { home: "/Users/x" }),
      seatbeltWorkerProfile("/w", { home: "/Users/x", runtimeRead: [] }),
    ]) {
      for (const rule of ["(deny lsopen)", "(deny appleevent-send)", "(deny job-creation)"])
        expect(p).toContain(rule);
      expect(p.indexOf("siriactionsd")).toBeGreaterThan(p.indexOf("(allow default)"));
      expect(p.lastIndexOf("(deny file-read* file-write*")).toBeGreaterThan(p.indexOf("(deny lsopen)"));
    }
  });
});

/** Своя программа-пробник: оставляет файл, если её удалось запустить. */
describe.runIf(mac)("Seatbelt: программа не запускается снаружи (BUG-057)", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-escape-")));
  const ws = join(dir, "ws");
  const app = join(ws, "Probe.app");
  const bin = join(app, "Contents", "MacOS", "probe");
  const mark = join(dir, "opened");
  const id = `test.tulpar.probe${process.pid}`;
  const sh = (command: string) =>
    runCommand({ command, cwd: ws, sandbox: seatbeltSandbox(), timeoutMs: 20_000 });

  beforeAll(() => {
    mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
    writeFileSync(
      join(app, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>probe</string><key>CFBundleIdentifier</key><string>${id}</string><key>LSBackgroundOnly</key><true/></dict></plist>`,
    );
    writeFileSync(bin, `#!/bin/sh\n/usr/bin/touch "${mark}"\n`);
    chmodSync(bin, 0o755);
  });
  afterAll(() => {
    spawnSync("/usr/bin/pkill", ["-f", bin]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("open и «Быстрые команды» отвечают ошибкой, ничего не запускается", async () => {
    const r = await sh(`open -g "${app}"; echo "open=$?"; shortcuts list; echo "shortcuts=$?"`);
    expect(r.output).toMatch(/open=1/);
    expect(r.output).toMatch(/shortcuts=[1-9]/);
    await sleep(1_000);
    expect(existsSync(mark)).toBe(false);
  }, 30_000);

  it("AppleScript без других программ работает", async () => {
    expect((await sh("osascript -e 'return 2+3'")).output).toContain("5");
  }, 30_000);
});
