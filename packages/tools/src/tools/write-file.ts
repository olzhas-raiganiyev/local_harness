import { writeFile as fsWrite, mkdir, readFile, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { defineTool } from "../define.js";
import { countLines, unifiedDiff } from "../diff.js";
import { ToolError } from "../types.js";

export const writeFile = defineTool({
  name: "write_file",
  description:
    "Создать файл или перезаписать его целиком (папки создаются сами). Для точечной правки существующего файла используй edit_file. " +
    'Пример: {"path": "/ws/notes/todo.md", "content": "# План\\n- шаг 1\\n"}',
  params: z
    .object({
      path: z.string().describe("Абсолютный путь к файлу"),
      content: z.string().describe("Полное новое содержимое"),
    })
    .strict(),
  example: { path: "/ws/notes/todo.md", content: "# План\n" },
  async run(args, env) {
    const path = await env.ws.resolve(args.path, "write");
    const st = await stat(path).catch(() => null);
    if (st?.isDirectory()) throw new ToolError(`${args.path} — папка, а не файл.`);
    const before = st ? await readFile(path, "utf8") : null;
    await mkdir(dirname(path), { recursive: true });
    await fsWrite(path, args.content, "utf8");
    const shown = env.ws.show(path);
    const lines = countLines(args.content);
    const diff = unifiedDiff(env.ws.rel(path), before ?? "", args.content);
    return {
      content: before === null ? `Создан ${shown} (${lines} строк)` : `Перезаписан ${shown} (${lines} строк)`,
      metadata: { path: shown, lines, created: before === null },
      fileChanges:
        before === args.content ? [] : [{ path: shown, kind: before === null ? "create" : "modify", diff }],
    };
  },
});
