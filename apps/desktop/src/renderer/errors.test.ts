import { describe, expect, it } from "vitest";
import { ipcErrorMessage } from "./errors.js";

describe("ipcErrorMessage", () => {
  it("срезает приставку Electron у ошибок IPC", () => {
    const e = new Error(
      "Error invoking remote method 'harness:connection': Error: Демон не запустился (код 2).",
    );
    expect(ipcErrorMessage(e)).toBe("Демон не запустился (код 2).");
  });

  it("обычные ошибки и не-ошибки — как есть", () => {
    expect(ipcErrorMessage(new Error("Папки нет: /x"))).toBe("Папки нет: /x");
    expect(ipcErrorMessage("сбой")).toBe("сбой");
  });
});
