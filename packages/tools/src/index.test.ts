import { describe, expect, it } from "vitest";
import { truncateHeadTail } from "./index.js";

describe("truncateHeadTail", () => {
  it("короткий текст не меняется", () => {
    expect(truncateHeadTail("abc", 10)).toBe("abc");
  });

  it("длинный текст: голова + хвост + подсказка", () => {
    const out = truncateHeadTail("a".repeat(50) + "b".repeat(50), 20);
    expect(out.startsWith("a".repeat(10))).toBe(true);
    expect(out.endsWith("b".repeat(10))).toBe(true);
    expect(out).toContain("обрезано 80 символов");
  });
});
