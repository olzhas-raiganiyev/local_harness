/**
 * Названия для распознавания речи (U-02): Whisper пишет «крит-эвентас», а с подсказкой из чата — «Creed Aventus».
 * Берём имена и латинские слова из русского текста, новые сообщения первыми. Дальше Mac это не уходит.
 */
const MAX_CHARS = 300;
const LATIN = /\p{Script=Latin}/gu;
const CYRILLIC = /\p{Script=Cyrillic}/gu;
const WORD = String.raw`[\p{L}\p{N}][\p{L}\p{N}+#'’-]*(?:\.[\p{L}\p{N}]+)*`;
/** Несколько слов с большой буквы подряд; с одной — обычное начало предложения. */
const NAMES = new RegExp(String.raw`(?<![\p{L}\p{N}_.])\p{Lu}(?:${WORD})?(?: \p{Lu}(?:${WORD})?){0,3}`, "gu");
const FOREIGN = /(?<![\p{L}\p{N}_.])[A-Za-z][\w+#'’.-]*(?: [A-Za-z][\w+#'’.-]*){0,2}/gu;
const START = /(?:^|[.!?…:;|>*#«"(\n•—–-])\s*$/u;

const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;

function terms(raw: string): string[] {
  const text = raw
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "\n")
    .replace(/(?:^|(?<=\s))[~.]*\/\S+/g, "\n")
    .replace(/`/g, "");
  const found: Array<[number, string]> = [];
  // в английском тексте латиница — обычные слова, а в русском — почти всегда название
  if (count(text, CYRILLIC) >= count(text, LATIN) / 2)
    for (const m of text.matchAll(FOREIGN)) found.push([m.index, m[0]]);
  for (const m of text.matchAll(NAMES)) if (!START.test(text.slice(0, m.index))) found.push([m.index, m[0]]);
  return found
    .sort((a, b) => a[0] - b[0])
    .map(([, t]) => t.replace(/\.[a-z]{1,5}$/i, "").replace(/[.'’-]+$/, ""))
    .filter((t) => t.length > 2 && t.length <= 40 && !t.includes("_"));
}

export function dictationHint(texts: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  let size = 0;
  for (const t of [...texts.flatMap(terms), "Tulpar AI"]) {
    const key = t.toLowerCase();
    if (seen.has(key) || size + t.length + 2 > MAX_CHARS) continue;
    seen.add(key);
    out.push(t);
    size += t.length + 2;
  }
  return `${out.join(", ")}.`;
}
