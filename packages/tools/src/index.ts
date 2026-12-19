/** Лимит символов результата инструмента для модели (ARCHITECTURE §6). */
export const DEFAULT_OUTPUT_LIMIT = 4000;

/** Обрезает длинный вывод по схеме «голова + хвост» с подсказкой сузить запрос. */
export function truncateHeadTail(text: string, limit = DEFAULT_OUTPUT_LIMIT): string {
  if (text.length <= limit) return text;
  const half = Math.floor(limit / 2);
  const cut = text.length - half * 2;
  return `${text.slice(0, half)}\n… [обрезано ${cut} символов, сузь запрос] …\n${text.slice(-half)}`;
}
