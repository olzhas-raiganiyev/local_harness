import type { Item } from "@harness/protocol";
import { plural } from "./format.js";

/** Пропавшие файлы (BUG-033): что команда удалила или затёрла без копии. Без React. */

export interface Lost {
  count: number;
  files: { path: string; kind: "deleted" | "overwritten" | "emptied" }[];
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

export function lostIn(item: Item): Lost | null {
  const raw = item.type === "toolCall" ? (item.metadata?.lost as Partial<Lost> | undefined) : undefined;
  if (!raw || typeof raw.count !== "number" || !Array.isArray(raw.files)) return null;
  return { count: raw.count, files: raw.files };
}

/** Что пропало за ход и не вернулось: ни агент не восстановил, ни пользователь не откатил. */
export function lostInTurn(items: Item[]): Lost | null {
  let files: Lost["files"] = [];
  let hidden = 0; // сверх предела списка в metadata
  for (const i of items) {
    const lost = lostIn(i);
    if (lost) {
      files.push(...lost.files);
      hidden += lost.count - lost.files.length;
    }
    if (i.type === "revert" && i.scope === "turn") {
      files = [];
      hidden = 0;
      continue;
    }
    const back = new Set(
      i.type === "revert" ? i.paths : i.type === "toolCall" ? strings(i.metadata?.restored) : [],
    );
    if (back.size) files = files.filter((f) => !back.has(f.path));
  }
  return files.length + hidden ? { count: files.length + hidden, files } : null;
}

/** «Удалены 10 файлов», «Затёрт 1 файл»; вперемешку — «Пропали 3 файла». */
export function lostTitle({ count, files }: Lost): string {
  const one = count % 10 === 1 && count % 100 !== 11;
  const kinds = new Set(files.map((f) => f.kind));
  const [single, many] =
    kinds.size !== 1
      ? ["Пропал", "Пропали"]
      : {
          deleted: ["Удалён", "Удалены"],
          overwritten: ["Затёрт", "Затёрты"],
          emptied: ["Опустел", "Опустели"],
        }[[...kinds][0] as Lost["files"][number]["kind"]];
  return `${one ? single : many} ${plural(count, "файл", "файла", "файлов")}`;
}
