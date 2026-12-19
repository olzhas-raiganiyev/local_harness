import { describe, expect, it } from "vitest";
import { checkSqliteRuntime, harnessHome } from "./index.js";

describe("core runtime", () => {
  it("node:sqlite с FTS5", () => {
    const r = checkSqliteRuntime();
    expect(r.fts5).toBe(true);
    expect(r.sqlite).toMatch(/^3\./);
  });

  it("HARNESS_HOME переопределяет каталог", () => {
    expect(harnessHome({ HARNESS_HOME: "/tmp/h" })).toBe("/tmp/h");
    expect(harnessHome({})).toMatch(/\.harness$/);
  });
});
