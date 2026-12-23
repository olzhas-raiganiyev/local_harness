import type { Item } from "@harness/protocol";
import { compactionView, PRUNE_MIN_CHARS, pruneArguments, prunedNote, replayArguments } from "./history.js";
import type { HistoryEntry } from "./store/store.js";

/**
 * Двухфазная компакция (P2-03, D-046; идея Hermes context compression, резерв как RESERVE_MIN у OpenCode).
 * Порог — доля окна (~60%), но не выше «окно минус резерв».
 * Фаза 1 (бесплатная, D-047): заглушки вместо результатов — сначала устаревших (повтор того же
 * вызова, чтение файла, который потом меняли), затем самых крупных; последний шаг не трогаем;
 * сжимаем только до pruneTarget порога, а не всё подряд.
 * Фаза 2: резюме; хвост — последние шаги в пределах бюджета, дословно.
 */

export interface CompactionPolicy {
  /** Доля окна, с которой начинается сжатие (по умолчанию 0,6). */
  ratio: number;
  /** Резерв под ответ и резюме: не больше этого числа токенов и не больше четверти окна. */
  reserveMax: number;
  /** Бюджет дословного хвоста при резюме — доля порога. */
  tailShare: number;
  /** Фаза 1 сжимает до этой доли порога (запас, чтобы следующее сжатие было не через шаг). */
  pruneTarget: number;
  /** Фаза 1 записывается, только если экономит не меньше этой доли промпта (иначе — сразу резюме). */
  minPruneGain: number;
  /** Если после фазы 1 промпт всё ещё больше этой доли порога — фаза 2 (резюме). */
  summaryShare: number;
  /** Лимит токенов на само резюме. */
  summaryMaxTokens: number;
}

export const DEFAULT_COMPACTION: CompactionPolicy = {
  ratio: 0.6,
  reserveMax: 16_384,
  tailShare: 0.35,
  pruneTarget: 0.75,
  minPruneGain: 0.05,
  summaryShare: 0.9,
  summaryMaxTokens: 1_200,
};

export interface Thresholds {
  /** Сжимать, когда оценка промпта больше. */
  threshold: number;
  /** Бюджет хвоста при резюме, токенов. */
  tail: number;
  /** Фаза 1 сжимает до этого. */
  pruneTo: number;
  /** После фазы 1 больше этого — нужна фаза 2. */
  summaryAbove: number;
}

export function thresholds(window: number, p: CompactionPolicy = DEFAULT_COMPACTION): Thresholds {
  const reserve = Math.min(p.reserveMax, Math.floor(window / 4));
  const threshold = Math.floor(Math.min(window * p.ratio, window - reserve));
  return {
    threshold,
    tail: Math.floor(threshold * p.tailShare),
    pruneTo: Math.floor(threshold * p.pruneTarget),
    summaryAbove: Math.floor(threshold * p.summaryShare),
  };
}

/** Картинки результата в «символах» (3 на токен): в тексте их нет, а место в окне они занимают. */
const imageChars = (c: Extract<Item, { type: "toolCall" }>): number =>
  (c.images ?? []).reduce((n, im) => n + im.tokens * 3, 0);

/** Сколько символов элемент добавляет в промпт (грубо, для выбора границы хвоста). */
function itemChars(item: Item): number {
  switch (item.type) {
    case "userMessage":
    case "agentMessage":
      return item.text.length;
    case "toolCall":
      return item.arguments.length + (item.content?.length ?? 0) + imageChars(item) + 40;
    case "nudge":
      return item.text.length;
    case "instructions":
      return item.kind === "update" ? item.text.length : 0;
    default:
      return 0;
  }
}

/** Единица хвоста: шаг модели (все его элементы) или отдельное сообщение — пары не рвутся. */
function unitKey(e: HistoryEntry, i: number): string {
  const it = e.item;
  if (it.type === "agentMessage" || it.type === "toolCall" || it.type === "reasoning")
    return `${it.turnId}:${e.step}`;
  return `#${i}`;
}

/**
 * Начало защищённого хвоста: самые поздние единицы, суммарно не больше tailChars,
 * но минимум одна. null — сжимать нечего (до хвоста нет ничего нового после `after`).
 * @param after индекс прежней границы (элементы до неё уже сжаты)
 */
export function chooseKeepFrom(entries: HistoryEntry[], tailChars: number, after = -1): string | null {
  let chars = 0;
  let keep = -1;
  let i = entries.length - 1;
  while (i >= 0) {
    const key = unitKey(entries[i] as HistoryEntry, i);
    let j = i;
    let unit = 0;
    while (j >= 0 && unitKey(entries[j] as HistoryEntry, j) === key) {
      unit += itemChars((entries[j] as HistoryEntry).item);
      j--;
    }
    if (keep !== -1 && chars + unit > tailChars) break;
    chars += unit;
    keep = j + 1;
    i = j;
  }
  // граница должна сдвинуться вперёд и оставить что-то содержательное до себя
  if (keep <= 0 || keep <= after) return null;
  const before = entries.slice(Math.max(0, after), keep);
  if (!before.some((e) => e.item.type === "toolCall" || e.item.type === "agentMessage")) return null;
  return entries[keep]?.item.id ?? null;
}

type ToolCallItem = Extract<Item, { type: "toolCall" }>;

const pathOf = (c: ToolCallItem): string | undefined => {
  try {
    const p = (JSON.parse(c.arguments) as { path?: unknown }).path;
    return typeof p === "string" ? p : undefined;
  } catch {
    return undefined;
  }
};

/** Сколько символов освободит заглушка вместо результата вызова. */
export function resultGain(c: ToolCallItem): number {
  const content = c.content ?? "";
  const text =
    content.length > PRUNE_MIN_CHARS ? Math.max(0, content.length - prunedNote(content.length).length) : 0;
  return text + imageChars(c);
}

/** Сколько символов освободит сокращение длинных аргументов вызова. */
export function argsGain(c: ToolCallItem): number {
  const args = replayArguments(c.arguments);
  return Math.max(0, args.length - pruneArguments(args).length);
}

/**
 * Аргументы вызовов стольких последних шагов модели сокращаются только в крайнем случае (когда
 * больше нечего сворачивать): это свежие примеры её собственных вызовов, и пометку в них она
 * копирует в новые вызовы (BUG-017). Такой копии не даёт исполниться PLACEHOLDER_IN_ARGS.
 */
export const ARGS_PROTECT_STEPS = 4;

export interface PruneChoice {
  /** Вызовы, чьи результаты сворачиваются. */
  pruned: string[];
  /** Вызовы, чьи длинные аргументы сокращаются до начала. */
  prunedArgs: string[];
}

/**
 * Фаза 1 (D-047): какие вызовы свернуть, чтобы освободить needChars символов.
 * Кандидаты — видимые, ещё не свёрнутые вызовы, кроме последнего шага модели (его результаты
 * модель ещё не видела). Порядок: 0 — повтор (дальше есть тот же инструмент с теми же
 * аргументами); 1 — устарело (чтение файла, который потом писали/правили, или запись/правка,
 * после которой файл перечитан); 2 — остальное. Внутри — крупные первыми.
 * Аргументы вызовов последних ARGS_PROTECT_STEPS шагов — отдельными кандидатами в самом конце.
 * Пусто — сворачивать нечего.
 */
export function choosePrune(entries: HistoryEntry[], needChars: number): PruneChoice {
  const { start, isPruned, isArgsPruned } = compactionView(entries);
  const calls: { c: ToolCallItem; i: number; key: string }[] = [];
  const stepKeys: string[] = [];
  for (const [i, e] of entries.entries()) {
    const it = e.item;
    if (it.type === "toolCall" || it.type === "agentMessage") {
      const key = `${it.turnId}:${e.step}`;
      if (stepKeys.at(-1) !== key) stepKeys.push(key);
    }
    if (it.type === "toolCall" && i >= start) calls.push({ c: it, i, key: `${it.turnId}:${e.step}` });
  }
  const lastKey = stepKeys.at(-1) ?? "";
  const argsProtected = new Set(stepKeys.slice(-ARGS_PROTECT_STEPS));
  const WRITES = new Set(["write_file", "edit_file"]);
  const rank = (k: number): 0 | 1 | 2 => {
    const { c } = calls[k] as (typeof calls)[number];
    const later = calls.slice(k + 1).map((x) => x.c);
    if (later.some((x) => x.tool === c.tool && x.arguments === c.arguments)) return 0;
    const path = pathOf(c);
    if (path !== undefined) {
      if (c.tool === "read_file" && later.some((x) => WRITES.has(x.tool) && pathOf(x) === path)) return 1;
      if (WRITES.has(c.tool) && later.some((x) => x.tool === "read_file" && pathOf(x) === path)) return 1;
    }
    return 2;
  };
  type Cand = { id: string; i: number; rank: number; gain: number; part: "res" | "args" };
  const cands: Cand[] = [];
  for (const [k, x] of calls.entries()) {
    if (x.key === lastKey) continue;
    const r = rank(k);
    const res = isPruned(x.c.id, x.i) ? 0 : resultGain(x.c);
    const args = isArgsPruned(x.c.id, x.i) ? 0 : argsGain(x.c);
    if (argsProtected.has(x.key)) {
      if (res > 0) cands.push({ id: x.c.id, i: x.i, rank: r, gain: res, part: "res" });
      if (args > 0) cands.push({ id: x.c.id, i: x.i, rank: 3, gain: args, part: "args" });
    } else {
      if (res > 0) cands.push({ id: x.c.id, i: x.i, rank: r, gain: res, part: "res" });
      // аргументы старого вызова идут вместе с его результатом (тот же ранг)
      if (args > 0) cands.push({ id: x.c.id, i: x.i, rank: r, gain: args, part: "args" });
    }
  }
  cands.sort((a, b) => a.rank - b.rank || b.gain - a.gain || a.i - b.i);
  const out: PruneChoice = { pruned: [], prunedArgs: [] };
  let saved = 0;
  for (const x of cands) {
    if (saved >= needChars) break;
    (x.part === "res" ? out.pruned : out.prunedArgs).push(x.id);
    saved += x.gain;
  }
  return out;
}

/** Индекс последней границы компакции (keepFrom) или -1. */
export function lastBoundary(entries: HistoryEntry[]): number {
  const index = new Map(entries.map((e, i) => [e.item.id, i]));
  let b = -1;
  for (const { item } of entries) {
    if (item.type === "compaction" && item.keepFrom !== undefined)
      b = Math.max(b, index.get(item.keepFrom) ?? -1);
  }
  return b;
}

export const SUMMARY_INSTRUCTION = `[Служебно: сжатие контекста] Контекст почти заполнен. Составь резюме всей работы выше, чтобы продолжить без старых сообщений: последние шаги и постановка задачи сохранятся дословно. Если выше уже есть резюме — обнови его, не теряя важного. Строго по шаблону:
## Цель
## Прогресс
(что сделано и чем проверено)
## Решения
(что выбрано и почему)
## Файлы
(пути и что в них важно или изменено)
## Следующие шаги
## Критичный контекст
(точные имена, значения, ошибки, команды)
Только резюме, без вызовов инструментов, не длиннее 400 слов.`;
