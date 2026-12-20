import assert from "node:assert/strict";
import { test } from "node:test";
import { daysBetween, formatRange, parseIsoDate } from "../src/index.js";

test("parseIsoDate", () => {
  assert.equal(parseIsoDate("2026-03-09").toISOString(), "2026-03-09T00:00:00.000Z");
  assert.throws(() => parseIsoDate("2026-02-30"), RangeError);
  assert.throws(() => parseIsoDate("09.03.2026"), RangeError);
});

test("daysBetween", () => {
  assert.equal(daysBetween(parseIsoDate("2026-01-01"), parseIsoDate("2026-03-01")), 59);
});

test("formatRange", () => {
  assert.equal(formatRange("2026-03-01..2026-03-10"), "10 дней (1 мар – 10 мар)");
  assert.equal(formatRange("2026-12-31..2027-01-10"), "11 дней (31 дек – 10 янв)");
  assert.equal(formatRange("2026-05-01..2026-05-01"), "1 день (1 мая – 1 мая)");
  assert.equal(formatRange("2026-05-01..2026-05-21"), "21 день (1 мая – 21 мая)");
  assert.equal(formatRange("2026-05-01..2026-05-22"), "22 дня (1 мая – 22 мая)");
  assert.throws(() => formatRange("2026-05-02..2026-05-01"), RangeError);
});
