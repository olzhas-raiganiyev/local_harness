import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { runCommand } from "./exec.js";
import { defaultSandbox, noSandbox } from "./sandbox.js";

/** Сколько звуковых устройств видно и закрыты ли микрофон с камерой. Звук проба не читает: только спрашивает. */
const PROBE = `
import ctypes, os
audio = ctypes.CDLL("/System/Library/Frameworks/CoreAudio.framework/CoreAudio")
class Address(ctypes.Structure):
    _fields_ = [("selector", ctypes.c_uint32), ("scope", ctypes.c_uint32), ("element", ctypes.c_uint32)]
code = lambda s: int.from_bytes(s.encode(), "big")
size = ctypes.c_uint32(0)
audio.AudioObjectGetPropertyDataSize(1, ctypes.byref(Address(code("dev#"), code("glob"), 0)), 0, None, ctypes.byref(size))
box = ctypes.CDLL("/usr/lib/libsandbox.1.dylib")
box.sandbox_check.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
denied = [box.sandbox_check(os.getpid(), op, 0) for op in (b"device-microphone", b"device-camera")]
print(size.value // 4, *denied)
`;

const dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-mic-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = async (command: string, sandbox = defaultSandbox()) =>
  (await runCommand({ command, cwd: dir, sandbox, timeoutMs: 20_000 })).output.trim();

/** Python из инструментов Xcode: без них проверять нечем. */
const python = (() => {
  if (defaultSandbox().kind !== "seatbelt") return false;
  try {
    execFileSync("/usr/bin/xcode-select", ["-p"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

it.skipIf(!python)("команды агента не видят микрофон, а звуковые файлы обрабатывают", async () => {
  writeFileSync(join(dir, "probe.py"), PROBE);
  const [devices, ...open] = (await run("/usr/bin/python3 probe.py", noSandbox)).split(" ");
  expect(open).toEqual(["0", "0"]);
  // на Mac без звуковых устройств сравнивать не с чем, но запрет виден и там
  if (Number(devices) === 0) console.warn("звуковых устройств нет");
  expect(await run("/usr/bin/python3 probe.py")).toBe("0 1 1");
  expect(
    await run("say -o a.aiff проверка && afconvert -f WAVE -d LEI16@16000 -c 1 a.aiff a.wav && echo ok"),
  ).toBe("ok");
});
