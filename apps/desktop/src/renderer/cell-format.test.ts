import { expect, it } from "vitest";
import { formatCell } from "./cell-format.js";

/** Пробелы тысяч у Intl неразрывные: в ожиданиях обычные, чтобы их было видно. */
const f = (v: Parameters<typeof formatCell>[0], format?: string, epoch1904?: boolean) =>
  formatCell(v, format, epoch1904).replace(/[\u00a0\u202f]/g, " ");

it("числа: разряды, дробная часть, проценты, деньги, отрицательные", () => {
  expect(f(1234567.891, "#,##0.00")).toBe("1 234 567,89");
  expect(f(1234, "#,##0")).toBe("1 234");
  expect(f(1234.5, "0")).toBe("1235");
  expect(f(0.1234, "0.0%")).toBe("12,3%");
  expect(f(0.16, "0%")).toBe("16%");
  expect(f(95000, '#,##0 "₸"')).toBe("95 000 ₸");
  expect(f(95000, "#,##0\\ [$₽-419]")).toBe("95 000 ₽");
  expect(f(-95, "[$$-409]#,##0.00")).toBe("-$95,00");
  expect(f(-5, "#,##0;[Red](#,##0)")).toBe("(5)");
  expect(f(0, '0.00;-0.00;"—"')).toBe("—");
  expect(f(7, "00000")).toBe("00007");
  expect(f(2500000, "0.0,,")).toBe("2,5");
  expect(f(12345, "0.00E+00")).toBe("1,23E+04");
  expect(f(1.5, "0.##")).toBe("1,5");
  expect(f(-0.001, "0.00")).toBe("0,00");
});

it("«Общий» и незнакомый формат — число как есть", () => {
  expect(f(1234.5)).toBe("1234,5");
  expect(f(0.1 + 0.2)).toBe("0,3");
  expect(f(5, "# ?/?")).toBe("5");
  expect(f(null)).toBe("");
  expect(f(true)).toBe("ИСТИНА");
  expect(f("#DIV/0!")).toBe("#DIV/0!");
  expect(f("Aventus", '@" мл"')).toBe("Aventus мл");
});

it("даты и время: день, месяц словами, минуты и месяцы не путаются", () => {
  expect(f(46027, "dd.mm.yyyy")).toBe("05.01.2026");
  expect(f(46027, "yyyy-mm-dd")).toBe("2026-01-05");
  expect(f(46027, "d mmmm yyyy")).toBe("5 января 2026");
  expect(f(46027, "mmmm yyyy")).toBe("январь 2026");
  expect(f(46027, "mmm yy")).toBe("янв 26");
  expect(f(46027.5625, "dd.mm.yyyy hh:mm")).toBe("05.01.2026 13:30");
  expect(f(46027.5625, "h:mm AM/PM")).toBe("1:30 PM");
  expect(f(1.5, "[h]:mm:ss")).toBe("36:00:00");
  expect(f(0.5, "mm:ss")).toBe("00:00");
  expect(f(1, "dd.mm.yyyy")).toBe("01.01.1900");
  expect(f(44565, "dd.mm.yyyy", true)).toBe("05.01.2026");
});
