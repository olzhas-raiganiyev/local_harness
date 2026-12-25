import { describe, expect, it } from "vitest";
import { overlap, splitAddress } from "./browser.js";

describe("панель «Браузер» (P5-06)", () => {
  it("в адресе отдельно узел, остальное читаемо", () => {
    expect(splitAddress("https://shop.test/")).toEqual({ host: "shop.test", rest: "" });
    expect(splitAddress("https://shop.test:81/%D0%BA%D0%BE%D1%84%D0%B5?q=1")).toEqual({
      host: "shop.test:81",
      rest: "/кофе?q=1",
    });
    // имя и пароль в адресе не должны выдавать себя за узел
    expect(splitAddress("https://bank.test@evil.test/x").host).toBe("evil.test");
    expect(splitAddress("не адрес")).toEqual({ host: "", rest: "не адрес" });
  });

  it("меню поверх страницы — только если они и правда пересеклись", () => {
    const page = { x: 600, y: 100, width: 500, height: 600 };
    expect(overlap(page, { x: 550, y: 90, width: 100, height: 40 })).toBe(true);
    expect(overlap(page, { x: 300, y: 100, width: 300, height: 600 })).toBe(false);
    expect(overlap(page, { x: 600, y: 50, width: 500, height: 50 })).toBe(false);
  });
});
