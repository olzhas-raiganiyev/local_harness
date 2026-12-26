import type { ReasoningEffort } from "./reasoning.js";

/**
 * Профиль модели: настройки, подобранные по замерам (docs/evals/phase0.md).
 * Профиль — это данные, а не код: новые модели добавляются сюда после прогона evals.
 */
export interface ModelProfile {
  id: string;
  /** Совпадение по ключу модели в LM Studio. */
  match: RegExp;
  reasoning: {
    /** Механические шаги (чтение, правка, запуск): быстрее при той же точности. */
    mechanical: ReasoningEffort;
    /** Планирование, разбор сложной задачи. */
    planning: ReasoningEffort;
  };
  /** Целевое окно контекста для харнесса (сервер может выделить больше). */
  contextTarget: number;
  /** Порог ранней компакции, доля окна (ARCHITECTURE §1). */
  compactAt: number;
  maxOutputTokens: number;
  notes: string;
}

export const PROFILES: readonly ModelProfile[] = [
  {
    id: "qwen3.8-27b",
    match: /qwen3\.8-27b/i,
    reasoning: { mechanical: "none", planning: "low" },
    contextTarget: 65_536,
    compactAt: 0.6,
    maxOutputTokens: 4096,
    notes:
      "Dense 27B, MLX 6-bit. Фаза 0: tool calling 16/16 и 24/24, ~40 ток/с, prefill ~1000 ток/с. none в 2–5 раз быстрее low.",
  },
  {
    id: "qwen4-35b-a3b",
    match: /qwen4-35b-a3b/i,
    reasoning: { mechanical: "none", planning: "low" },
    contextTarget: 65_536,
    compactAt: 0.6,
    maxOutputTokens: 4096,
    notes:
      "MoE ~3B активных, MLX 4-bit, 32 ГБ. docs/evals/qwen4.md: v1 71/72, v2 35/36, 130–230 ток/с, prefill ~5000 ток/с. Режимы рассуждений на наборах не сравнивали.",
  },
  {
    id: "default",
    match: /.*/,
    reasoning: { mechanical: "none", planning: "low" },
    contextTarget: 32_768,
    compactAt: 0.6,
    maxOutputTokens: 2048,
    notes: "Осторожные значения для незнакомой модели.",
  },
];

export function profileFor(modelKey: string): ModelProfile {
  // последний элемент — default с match /.*/, поэтому find всегда что-то находит
  return PROFILES.find((p) => p.match.test(modelKey)) as ModelProfile;
}
