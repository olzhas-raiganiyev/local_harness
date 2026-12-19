import { describe, expect, it } from "vitest";
import { normalizeReasoningEffort } from "./index.js";

describe("normalizeReasoningEffort (BUG-002)", () => {
  it("off → none, on → medium", () => {
    expect(normalizeReasoningEffort("off")).toBe("none");
    expect(normalizeReasoningEffort("ON")).toBe("medium");
  });

  it("допустимые значения проходят как есть", () => {
    expect(normalizeReasoningEffort("low")).toBe("low");
    expect(normalizeReasoningEffort("xhigh")).toBe("xhigh");
  });

  it("мусор → ошибка", () => {
    expect(() => normalizeReasoningEffort("max")).toThrow(/Недопустимый/);
  });
});
