import type { ToolSchema } from "@harness/model";
import type { AgentMode } from "@harness/protocol";

/**
 * Режимы агента (P2-07, D-054). build — обычная работа; plan — только изучить и спланировать:
 * инструментов записи нет в списке модели, bash — только с одобрением, итог — план в todo.
 * Режим — свойство треда, применяется со следующего хода; модель узнаёт о смене служебным
 * сообщением в истории (системный промпт не меняется).
 */

/** Инструменты, которых нет у модели в режиме plan. Порядок остальных не меняется. */
export const PLAN_HIDDEN_TOOLS = new Set(["write_file", "edit_file", "browser"]);

export const MODE_TEXT: Record<AgentMode, string> = {
  plan: "[Служебно: режим «план». Только изучай и планируй: инструменты записи (write_file, edit_file) недоступны, bash — только для чтения и проверок и только с одобрением пользователя. Итог — пошаговый план в todo и краткий ответ: что сделать, в каких файлах, какие риски и как проверить. К реализации не переходи.]",
  build:
    "[Служебно: режим «сборка». Можно менять файлы и запускать команды. Если в todo есть план — выполняй его по шагам и отмечай выполненное.]",
};

export const MSG_PLAN_BLOCKED =
  "Не выполнено: режим «план» — файлы не меняются. Запиши это действие шагом плана в todo; пользователь переключит режим на «сборку».";

export const MSG_PLAN_BROWSER =
  "Не выполнено: режим «план» — на сайтах ничего не нажимается и не отправляется. Читать их можно через web_fetch. Запиши это действие шагом плана в todo.";

/** Встроенный инструмент вопроса пользователю: выполняется runner, ответ приходит из UI. */
export const ASK_USER = "ask_user";

export const askUserSchema: ToolSchema = {
  name: ASK_USER,
  description:
    "Спросить пользователя, когда без его решения дальше нельзя: выбор между вариантами, недостающие данные, подтверждение рискованного шага. Не спрашивай то, что можно выяснить инструментами. Ход ждёт ответа. " +
    'Пример: {"question": "Какую базу использовать?", "options": ["SQLite", "PostgreSQL"]}',
  parameters: {
    type: "object",
    properties: {
      question: { type: "string", description: "Вопрос одной-двумя фразами" },
      options: {
        type: "array",
        items: { type: "string" },
        maxItems: 6,
        description: "Варианты ответа (необязательно); свой ответ пользователь может дать всегда",
      },
    },
    required: ["question"],
    additionalProperties: false,
  },
};

export interface QuestionRequest {
  threadId: string;
  turnId: string;
  itemId: string;
  requestId: string;
  question: string;
  options?: string[];
}

export interface QuestionAnswer {
  answer?: string;
  skipped?: boolean;
}

/** Мост к клиенту (question/ask). Ход ждёт ответа; signal — прерывание хода. */
export type QuestionHandler = (req: QuestionRequest, signal: AbortSignal) => Promise<QuestionAnswer>;

export const MSG_NO_USER = "Спросить пользователя сейчас нельзя: реши сам и явно назови допущение в ответе.";

export function answerText(a: QuestionAnswer): string {
  const text = a.answer?.trim();
  return a.skipped || !text
    ? "Пользователь не стал отвечать. Реши сам и явно назови допущение в ответе."
    : `Ответ пользователя: ${text}`;
}
