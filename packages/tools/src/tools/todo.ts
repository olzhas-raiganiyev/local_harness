import { z } from "zod";
import { defineTool } from "../define.js";
import { ToolError } from "../types.js";

const MARK = { pending: "[ ]", in_progress: "[~]", completed: "[x]" } as const;

export const todo = defineTool({
  name: "todo",
  description:
    "План задачи из нескольких шагов: передай ВЕСЬ список заново при каждом изменении. Ровно один шаг in_progress. " +
    'Пример: {"todos": [{"content": "Прочитать тесты", "status": "completed"}, {"content": "Исправить функцию", "status": "in_progress"}, {"content": "Запустить тесты", "status": "pending"}]}',
  params: z
    .object({
      todos: z
        .array(
          z
            .object({
              content: z.string().min(1).describe("Шаг"),
              status: z.enum(["pending", "in_progress", "completed"]),
            })
            .strict(),
        )
        .max(30)
        .describe("Весь список шагов"),
    })
    .strict(),
  example: { todos: [{ content: "Прочитать тесты", status: "in_progress" }] },
  async run(args) {
    const active = args.todos.filter((t) => t.status === "in_progress").length;
    if (active > 1) throw new ToolError(`В работе ${active} шага, должен быть один. Остальные — pending.`);
    const done = args.todos.filter((t) => t.status === "completed").length;
    const list = args.todos.map((t) => `${MARK[t.status]} ${t.content}`).join("\n");
    return {
      content: args.todos.length ? `План (${done}/${args.todos.length}):\n${list}` : "План очищен.",
      metadata: { todos: args.todos },
    };
  },
});
