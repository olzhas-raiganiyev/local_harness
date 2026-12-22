import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCommand } from "./exec.js";
import { seatbeltSandbox, seatbeltWorkerProfile } from "./sandbox.js";

const mac = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");

/** Настоящий подключённый образ: свой, с уникальным именем, после теста отключается. */
describe.runIf(mac)("Seatbelt: подключённые диски (BUG-024)", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-vol-")));
  const name = `harness-test-${process.pid}`;
  const vol = `/Volumes/${name}`;
  const ws = join(dir, "ws");
  beforeAll(() => {
    mkdirSync(ws);
    const img = join(dir, "v.dmg");
    execFileSync("/usr/bin/hdiutil", [
      "create",
      "-size",
      "2m",
      "-fs",
      "HFS+",
      "-volname",
      name,
      "-quiet",
      img,
    ]);
    execFileSync("/usr/bin/hdiutil", ["attach", img, "-nobrowse", "-quiet"]);
    writeFileSync(join(vol, "s.txt"), "FOREIGN");
    mkdirSync(join(vol, "proj"));
    writeFileSync(join(vol, "proj", "a.txt"), "OWN");
  }, 60_000);
  afterAll(() => {
    spawnSync("/usr/bin/hdiutil", ["detach", vol, "-force", "-quiet"]);
    rmSync(dir, { recursive: true, force: true });
  }, 60_000);
  const sh = (command: string, cwd: string) =>
    runCommand({ command, cwd, sandbox: seatbeltSandbox(), timeoutMs: 20_000 });

  it("чужой диск не читается ни из bash, ни из воркера", async () => {
    const r = await sh(`cat ${vol}/s.txt; ls ${vol}; ls /Volumes`, ws);
    expect(r.output).not.toContain("FOREIGN");
    expect(r.output.match(/Operation not permitted/g)).toHaveLength(3);
    const p = seatbeltWorkerProfile(ws, { runtimeRead: [] });
    const w = spawnSync("/usr/bin/sandbox-exec", ["-p", p, "/bin/cat", `${vol}/s.txt`], { encoding: "utf8" });
    expect(w.stdout).toBe("");
    expect(w.stderr).toMatch(/Operation not permitted/);
  });

  it("рабочая папка на внешнем диске работает, соседние файлы закрыты", async () => {
    const r = await sh("cat a.txt; echo x > b.txt && cat b.txt; cat ../s.txt", join(vol, "proj"));
    expect(r.output).toMatch(/OWN[\s\S]*x/);
    expect(r.output).not.toContain("FOREIGN");
  });
});
