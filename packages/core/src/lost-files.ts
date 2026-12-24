import type { LostFile } from "./snapshots.js";

/**
 * Предупреждение о пропавших файлах (BUG-033): модель получает его вместе с результатом команды,
 * окно — в `metadata.lost` того же вызова.
 */

const TITLES: Record<LostFile["kind"], string> = {
  deleted: "удалены",
  overwritten: "затёрты другим файлом",
  emptied: "стали пустыми",
};
const SHOWN = 10;
const KEPT = 100;

/** Имя файла задаёт кто угодно: переводы строк в нём не должны выглядеть как текст харнесса. */
const safe = (path: string) => JSON.stringify(path).slice(1, -1).slice(0, 200);

export function lostNotice(lost: LostFile[]): string {
  const lines = (Object.keys(TITLES) as LostFile["kind"][]).flatMap((kind) => {
    const of = lost.filter((f) => f.kind === kind);
    if (!of.length) return [];
    const rest = of.length > SHOWN ? ` и ещё ${of.length - SHOWN}` : "";
    const names = of.slice(0, SHOWN).map((f) => `«${safe(f.path)}»`);
    return [`- ${TITLES[kind]} (${of.length}): ${names.join(", ")}${rest}`];
  });
  return [
    `[Проверка файлов: после этой команды пропало содержимое файлов: ${lost.length}. Копий в папке нет.`,
    ...lines,
    "Если пользователь об этом просил — продолжай. Если нет — команда сработала не так, как ты ожидал: не строй " +
      "догадок о потерянном, проверь папку и в ответе прямо скажи, какие файлы пропали. " +
      "Вернуть их может пользователь кнопкой «Откатить».]",
  ].join("\n");
}

export function lostMetadata(lost: LostFile[], back: LostFile[]): Record<string, unknown> {
  return {
    ...(lost.length
      ? { lost: { count: lost.length, files: lost.slice(0, KEPT).map(({ path, kind }) => ({ path, kind })) } }
      : {}),
    ...(back.length ? { restored: back.map((f) => f.path) } : {}),
  };
}
