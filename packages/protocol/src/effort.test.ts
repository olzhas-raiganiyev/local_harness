import { expect, it } from "vitest";
import { fitEffort } from "./items.js";

it("режим рассуждений подгоняется под модель: ближайший более сильный, иначе самый сильный", () => {
  expect(fitEffort("medium", ["none", "low", "high", "xhigh"])).toBe("high");
  expect(fitEffort("low", ["none", "low", "high"])).toBe("low");
  expect(fitEffort("xhigh", ["none", "low", "medium"])).toBe("medium");
  // выключенные рассуждения не включаем, а про неизвестную модель не гадаем
  expect(fitEffort("none", ["low", "high"])).toBe("none");
  expect(fitEffort("medium", [])).toBe("medium");
});
