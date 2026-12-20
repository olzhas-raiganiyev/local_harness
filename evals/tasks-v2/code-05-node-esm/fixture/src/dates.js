/** «2026-03-09» → Date (UTC, полночь). Неверная дата → RangeError. */
export function parseIsoDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new RangeError(`bad date: ${s}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo, d));
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) throw new RangeError(`bad date: ${s}`);
  return date;
}

/** Целое число суток между датами. */
export function daysBetween(a, b) {
  return Math.round((b - a) / 86400000);
}
