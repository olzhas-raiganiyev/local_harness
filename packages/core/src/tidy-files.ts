import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

/**
 * Копии, которые приложение складывает рядом с базой и раньше не убирало (P6-06): картинки, которые
 * увидела модель, расшифровки звука, готовые просмотры документов и полный вывод команд. Файлы человека
 * и вложения чатов сюда не входят.
 */
export const KEEP_FILES = 30 * 24 * 60 * 60_000;

/** Имена, которые даёт само приложение: чужой файл в этих папках останется. */
const OURS: Record<string, RegExp> = {
  images: /^[0-9a-f]{32}\.jpg$/,
  transcripts: /^[0-9a-f]{32}(\.[\w-]+)?\.json$/,
  previews: /^[0-9a-f]{32}\.(pdf|json)$/,
  "tool-output": /^[\w.-]+-[0-9a-z]+-[0-9a-f]{6}\.txt$/,
};

/** `home` — папка базы, `inUse` — на что ссылаются чаты, которые ещё живы. */
export async function tidyFiles(
  home: string,
  now: Date,
  inUse: Set<string>,
): Promise<{ files: number; bytes: number }> {
  const out = { files: 0, bytes: 0 };
  for (const [folder, ours] of Object.entries(OURS)) {
    const dir = join(home, folder);
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!e.isFile() || !ours.test(e.name) || inUse.has(e.name)) continue;
      const file = join(dir, e.name);
      const st = await stat(file).catch(() => null);
      if (!st || now.getTime() - st.mtimeMs < KEEP_FILES) continue;
      const gone = await rm(file).then(
        () => true,
        () => false,
      );
      if (gone) {
        out.files++;
        out.bytes += st.size;
      }
    }
  }
  return out;
}
