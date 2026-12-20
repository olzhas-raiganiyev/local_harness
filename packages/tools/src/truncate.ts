/** Лимит символов результата инструмента для модели (ARCHITECTURE §6). */
export const DEFAULT_OUTPUT_LIMIT = 4000;

/** Обрезает длинный вывод по схеме «голова + хвост» с подсказкой сузить запрос. */
export function truncateHeadTail(text: string, limit = DEFAULT_OUTPUT_LIMIT): string {
  if (text.length <= limit) return text;
  const half = Math.floor(limit / 2);
  const cut = text.length - half * 2;
  return `${text.slice(0, half)}\n… [обрезано ${cut} символов, сузь запрос] …\n${text.slice(-half)}`;
}

/**
 * То же, но результат гарантированно не длиннее limit (вместе с пометкой и хвостовой подсказкой).
 * Нужно, чтобы повторная обрезка в ядре не срезала подсказку «полный вывод в файле …».
 */
export function truncateToFit(text: string, limit = DEFAULT_OUTPUT_LIMIT, suffix = ""): string {
  if (text.length + suffix.length <= limit) return text + suffix;
  const marker = `\n… [обрезано ${text.length} символов, сузь запрос] …\n`;
  const budget = Math.max(0, limit - marker.length - suffix.length);
  const head = Math.ceil(budget / 2);
  const tail = budget - head;
  const cut = text.length - head - tail;
  const m = `\n… [обрезано ${cut} символов, сузь запрос] …\n`;
  return `${text.slice(0, head)}${m}${tail > 0 ? text.slice(-tail) : ""}${suffix}`.slice(
    0,
    Math.max(limit, 0),
  );
}
