import { daysBetween, parseIsoDate } from "./dates.js";

const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

/** «2026-03-01..2026-03-10» → «10 дней (1 мар – 10 мар)»; обе даты включительно. */
export function formatRange(spec) {
  const [a, b] = spec.split("..").map(parseIsoDate);
  if (b < a) throw new RangeError("end before start");
  const n = daysBetween(a, b) + 1;
  return `${n} ${plural(n)} (${a.getUTCDate()} ${MONTHS[a.getUTCMonth()]} – ${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]})`;
}

/** 1 день, 2 дня, 5 дней, 11 дней, 21 день, 22 дня. */
function plural(n) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1) return "день";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "дня";
  return "дней";
}
