import { describe, expect, it } from "vitest";
import { versionInfo } from "./index.js";

describe("cli", () => {
  it("versionInfo собирает версии из пакетов", () => {
    expect(versionInfo()).toMatch(/^harness \S+ · protocol \d+\.\d+\.\d+ · node \d+/);
  });
});
