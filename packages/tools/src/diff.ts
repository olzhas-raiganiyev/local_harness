import { createTwoFilesPatch } from "diff";

/** Unified diff для review-панели (3 строки контекста). Пустая строка — изменений нет. */
export function unifiedDiff(rel: string, before: string, after: string): string {
  if (before === after) return "";
  const patch = createTwoFilesPatch(`a/${rel}`, `b/${rel}`, before, after, undefined, undefined, {
    context: 3,
  });
  // первая строка «===…» лишняя
  return patch.replace(/^=+\n/, "");
}

export function countLines(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}
