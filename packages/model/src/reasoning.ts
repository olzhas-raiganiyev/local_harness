/** Значения reasoning_effort, которые принимает Chat Completions в LM Studio. */
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/**
 * Режимы рассуждений модели, от слабого к сильному. "on" — это «средний», отдельно он нужен, только
 * если других режимов у модели нет.
 */
export function effortsOf(options: readonly string[]): ReasoningEffort[] {
  const has = new Set(options.map((o) => o.trim().toLowerCase()));
  if (has.has("off")) has.add("none");
  const found = REASONING_EFFORTS.filter((e) => has.has(e));
  return has.has("on") && !found.some((e) => e !== "none") ? [...found, "medium"] : found;
}

/**
 * Приводит значение из capabilities модели к допустимому reasoning_effort.
 * LM Studio в /api/v1/models обещает "off"/"on", а Chat API их отвергает (BUG-002).
 */
export function normalizeReasoningEffort(value: string): ReasoningEffort {
  const v = value.trim().toLowerCase();
  if (v === "off") return "none";
  if (v === "on") return "medium";
  if ((REASONING_EFFORTS as readonly string[]).includes(v)) return v as ReasoningEffort;
  throw new Error(
    `Недопустимый reasoning_effort: ${value}. Допустимо: ${REASONING_EFFORTS.join(", ")}, off, on`,
  );
}
