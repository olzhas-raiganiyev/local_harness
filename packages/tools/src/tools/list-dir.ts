import { readdir, stat } from "node:fs/promises";
import { z } from "zod";
import { defineTool } from "../define.js";
import { ToolError } from "../types.js";

const MAX_ENTRIES = 500;

export const listDir = defineTool({
  name: "list_dir",
  description:
    "Показать содержимое папки: папки с «/» на конце, ссылки с «@». Не рекурсивно; для поиска по дереву — glob. " +
    'Пример: {"path": "/ws/src"}',
  params: z.object({ path: z.string().describe("Абсолютный путь к папке") }).strict(),
  example: { path: "/ws/src" },
  async run(args, env) {
    const path = await env.ws.resolve(args.path, "read");
    const st = await stat(path).catch(() => null);
    if (!st) throw new ToolError(`Папка не найдена: ${args.path}`);
    if (!st.isDirectory()) throw new ToolError(`${args.path} — файл. Используй read_file.`);
    const entries = (await readdir(path, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const shown = entries.slice(0, MAX_ENTRIES).map((e) => {
      if (e.isDirectory()) return `${e.name}/`;
      if (e.isSymbolicLink()) return `${e.name}@`;
      return e.name;
    });
    const more = entries.length > MAX_ENTRIES ? `\n… ещё ${entries.length - MAX_ENTRIES}` : "";
    return {
      content: shown.length ? shown.join("\n") + more : "(пусто)",
      metadata: { path: env.ws.show(path), entries: entries.length },
    };
  },
});
