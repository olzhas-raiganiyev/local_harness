import type { Item, TokenUsage } from "@harness/protocol";
import { type Lost, lostInTurn } from "./lost.js";
import { memoryCard } from "./memory.js";
import { type ItemView, itemText, type ThreadView, type TurnView, waitedMs } from "./state.js";

/**
 * Лента: элементы треда → то, что видит человек. Ход агента сворачивается в одну строку
 * «Работал 1 мин 12 с · 6 шагов», на виду остаются вопрос, ответ и изменения.
 * Чистые функции, тестируются без DOM.
 */

type ToolCall = Extract<Item, { type: "toolCall" }>;
type FileChange = Extract<Item, { type: "fileChange" }>;

export type WorkEntry =
  | { kind: "tool"; id: string; item: ToolCall; output: string; changes: FileChange[]; ms?: number }
  /** Промежуточный текст, рассуждения, инструкции, решение по одобрению. */
  | { kind: "text" | "reasoning" | "context" | "approval"; id: string; iv: ItemView };

export type Block =
  | { type: "user" | "text" | "note" | "memory" | "question"; id: string; iv: ItemView }
  | { type: "work"; id: string; entries: WorkEntry[]; live: boolean; ms: number }
  | { type: "plan"; id: string; item: ToolCall }
  | { type: "changes"; id: string; turnId: string; newest: boolean }
  /** Файлы, которые пропали за ход и не вернулись (BUG-033). */
  | { type: "lost"; id: string; lost: Lost }
  /** Время и токены законченного хода (U-01). */
  | { type: "spent"; id: string; ms: number; usage: TokenUsage }
  | { type: "queued"; id: string; text: string }
  | { type: "failed"; id: string; error: string }
  | { type: "stopped"; id: string }
  /** Закончились шаги (P6-01). `newest` — после этого ничего не было: можно продолжить. */
  | { type: "limit"; id: string; steps: number; newest: boolean };

const time = (iso: string | undefined): number => (iso ? Date.parse(iso) : Number.NaN);
const open = (t: TurnView | undefined) => t?.status === "running" || t?.status === "queued";

export function buildTimeline(v: ThreadView): Block[] {
  const blocks: Block[] = [];
  const lastTool = new Map<string, number>();
  const lastItem = new Map<string, number>();
  const plans = new Map<string, ToolCall>();
  const mutated = new Set<string>();
  v.order.forEach((id, k) => {
    const it = v.items[id]?.item;
    if (!it) return;
    lastItem.set(it.turnId, k);
    if (it.type === "toolCall") lastTool.set(it.turnId, k);
    if (it.type === "toolCall" && it.tool === "todo" && it.status !== "failed") plans.set(it.turnId, it);
    if (it.type === "snapshot" && it.reason === "tool") mutated.add(it.turnId);
  });
  const lostOf = (turnId: string) =>
    lostInTurn(v.order.flatMap((id) => v.items[id]?.item ?? []).filter((i) => i.turnId === turnId));
  const latest = Object.keys(v.turns).at(-1);
  const newest = [...lastItem.keys()].filter((t) => mutated.has(t)).at(-1);

  let work: Extract<Block, { type: "work" }> | null = null;
  let since = Number.NaN; // конец прошлого видимого блока: отсюда считается работа
  let until = Number.NaN;
  let waited = 0;
  let prevDone = Number.NaN;
  const planShown = new Set<string>();
  // записи памяти законченного хода стоят под свёрнутой работой, а не рвут её на части
  let notes: Block[] = [];
  const flush = () => {
    if (work) {
      work.ms = Math.max(0, (until || since) - since - waited) || 0;
      blocks.push(work);
    }
    blocks.push(...notes);
    notes = [];
    work = null;
    waited = 0;
  };
  const show = (b: Block, iv: ItemView) => {
    flush();
    blocks.push(b);
    since = time(iv.doneAt) || time(iv.item.createdAt);
    until = since;
  };
  const add = (e: WorkEntry, iv: ItemView, live: boolean) => {
    if (!work) {
      if (Number.isNaN(since)) since = time(iv.item.createdAt);
      work = { type: "work", id: e.id, entries: [], live, ms: 0 };
    }
    work.entries.push(e);
    until = time(iv.doneAt) || until;
  };

  v.order.forEach((id, k) => {
    const iv = v.items[id];
    if (!iv) return;
    const i = iv.item;
    const live = open(v.turns[i.turnId]);
    switch (i.type) {
      case "userMessage":
        show({ type: "user", id, iv }, iv);
        break;
      case "agentMessage": {
        if (iv.done && !itemText(iv).trim()) break; // модель вернула только пробелы рядом с вызовом
        // после хода на виду только итог; промежуточное — внутри свёрнутой работы
        if (!live && k < (lastTool.get(i.turnId) ?? -1)) add({ kind: "text", id, iv }, iv, live);
        else show({ type: "text", id, iv }, iv);
        break;
      }
      case "reasoning":
        if (itemText(iv).trim()) add({ kind: "reasoning", id, iv }, iv, live);
        break;
      case "instructions":
        if (i.kind === "update" || i.files.length) add({ kind: "context", id, iv }, iv, live);
        break;
      case "approvalRequest": {
        const wait = time(iv.doneAt) - time(i.createdAt);
        if (wait > 0) waited += wait; // человек думал, а не агент работал
        if (i.decision) add({ kind: "approval", id, iv }, iv, live);
        break;
      }
      case "toolCall": {
        if (i.tool === "ask_user") {
          show({ type: "question", id, iv }, iv);
          break;
        }
        if (memoryCard(i)) {
          if (live) show({ type: "memory", id, iv }, iv);
          else notes.push({ type: "memory", id, iv });
          break;
        }
        const plan = live && i.tool === "todo" ? plans.get(i.turnId) : undefined;
        if (plan) {
          if (!planShown.has(i.turnId)) {
            planShown.add(i.turnId);
            show({ type: "plan", id, item: plan }, iv);
          }
          break;
        }
        // вызовы одного ответа созданы вместе, а идут по очереди: начало — конец предыдущего
        const from = Math.max(time(i.createdAt), prevDone || 0);
        const ms = time(iv.doneAt) - from;
        add(
          { kind: "tool", id, item: i, output: iv.output, changes: [], ...(ms >= 0 ? { ms } : {}) },
          iv,
          live,
        );
        break;
      }
      case "fileChange": {
        const tool = (work as Extract<Block, { type: "work" }> | null)?.entries.findLast(
          (e) => e.kind === "tool",
        );
        if (tool?.kind === "tool") tool.changes.push(i);
        break;
      }
      case "revert":
      case "modeSwitch":
      case "webSwitch":
      case "compaction":
        show({ type: "note", id, iv }, iv);
        break;
      default: // snapshot, nudge — служебные
    }
    prevDone = time(iv.doneAt) || prevDone;

    if (lastItem.get(i.turnId) !== k) return;
    const turn = v.turns[i.turnId];
    if (!turn || live) return;
    flush();
    if (turn.status === "failed") blocks.push({ type: "failed", id: turn.id, error: turn.error ?? "" });
    if (turn.status === "interrupted") blocks.push({ type: "stopped", id: turn.id });
    const lost = mutated.has(i.turnId) ? lostOf(i.turnId) : null;
    if (lost) blocks.push({ type: "lost", id: i.turnId, lost });
    if (mutated.has(i.turnId))
      blocks.push({ type: "changes", id: i.turnId, turnId: i.turnId, newest: i.turnId === newest });
    if (turn.usage) {
      const ms = time(turn.endedAt) - time(turn.startedAt) - waitedMs(v, turn.id);
      blocks.push({ type: "spent", id: turn.id, ms: Math.max(0, ms) || 0, usage: turn.usage });
    }
    if (turn.limit)
      blocks.push({ type: "limit", id: turn.id, steps: turn.limit, newest: turn.id === latest });
  });
  flush();
  for (const t of Object.values(v.turns)) {
    if (lastItem.has(t.id)) continue;
    if (t.status === "queued" && t.text) blocks.push({ type: "queued", id: t.id, text: t.text });
    if (t.status === "failed") blocks.push({ type: "failed", id: t.id, error: t.error ?? "" });
  }
  return blocks;
}

/** Ход, чьи изменения показывает кнопка «Изменения» в шапке. */
export const changedTurn = (blocks: Block[]): string | undefined =>
  blocks.find((b) => b.type === "changes" && b.newest)?.id;

export const toolCount = (entries: WorkEntry[]): number => entries.filter((e) => e.kind === "tool").length;

/** Последние строки правки под идущим шагом: видно, что именно меняется. */
export function diffPreview(diff: string | undefined, max = 6): string[] {
  return (diff ?? "")
    .split("\n")
    .filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)( |$)/.test(l))
    .slice(0, max);
}
