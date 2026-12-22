import { describe, expect, it } from "vitest";
import { devLaunch, packagedLaunch } from "./daemon.js";

/** D-059: собранный .app запускает демон своим бинарником Electron в режиме node. */
describe("запуск демона", () => {
  it("из .app: CLI-бандл в Resources/cli, node — бинарник приложения с ELECTRON_RUN_AS_NODE", () => {
    const l = packagedLaunch("/Applications/Local Harness.app/Contents/Resources", "/bin/LH");
    expect(l.cli).toBe("/Applications/Local Harness.app/Contents/Resources/cli/harness.mjs");
    expect(l.node).toBe("/bin/LH");
    expect(l.env).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
  });

  it("из монорепо: системный node и apps/cli/dist/main.js, без ELECTRON_RUN_AS_NODE", () => {
    const l = devLaunch();
    expect(l.cli).toMatch(/apps\/cli\/dist\/main\.js$/);
    expect(l.env).toBeUndefined();
  });
});
