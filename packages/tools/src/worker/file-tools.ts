import type { ToolDef } from "../define.js";
import { editFile } from "../tools/edit-file.js";
import { glob } from "../tools/glob.js";
import { grep } from "../tools/grep.js";
import { listDir } from "../tools/list-dir.js";
import { readFile } from "../tools/read-file.js";
import { writeFile } from "../tools/write-file.js";

/** Инструменты, которые выполняются в воркере под Seatbelt (D-043). bash и todo — в процессе хоста. */
export const FILE_TOOLS: readonly ToolDef[] = [
  readFile,
  writeFile,
  editFile,
  listDir,
  glob,
  grep,
] as unknown as readonly ToolDef[];

export const FILE_TOOL_NAMES = new Set(FILE_TOOLS.map((d) => d.name));
