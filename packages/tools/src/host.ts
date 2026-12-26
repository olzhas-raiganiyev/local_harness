import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalAction } from "@harness/protocol";
import { isAudio, readAudio } from "./audio.js";
import { describeIssues, type ToolDef, toolSchema } from "./define.js";
import { imageTokens, isDocument } from "./documents.js";
import {
  checkPermission,
  type PermissionCheck,
  type PermissionRule,
  parseRuleKey,
  saveAlways,
} from "./permissions.js";
import { defaultSandbox, type Sandbox } from "./sandbox.js";
import { bash } from "./tools/bash.js";
import { editFile } from "./tools/edit-file.js";
import { glob } from "./tools/glob.js";
import { grep } from "./tools/grep.js";
import { listDir } from "./tools/list-dir.js";
import { readFile } from "./tools/read-file.js";
import { todo } from "./tools/todo.js";
import { writeFile as writeFileTool } from "./tools/write-file.js";
import { DEFAULT_OUTPUT_LIMIT, truncateToFit } from "./truncate.js";
import {
  type ImageRef,
  type RawImage,
  type ToolContext,
  ToolError,
  type ToolHostLike,
  type ToolInvocation,
  type ToolOutcome,
} from "./types.js";
import { isVideo, readVideo } from "./video.js";
import { viewDocument } from "./view.js";
import { FILE_TOOL_NAMES } from "./worker/file-tools.js";
import { FileWorkerPool } from "./worker/pool.js";
import { Workspace } from "./workspace.js";

/** Фиксированный порядок: меняется порядок — ломается кэш префикса (ARCHITECTURE §6). */
export const CORE_TOOLS: readonly ToolDef[] = [
  readFile,
  writeFileTool,
  editFile,
  listDir,
  glob,
  grep,
  bash,
  todo,
] as unknown as readonly ToolDef[];

export const CORE_TOOL_NAMES = CORE_TOOLS.map((t) => t.name);

export interface ToolHostOptions {
  /** Песочница для bash; по умолчанию Seatbelt на macOS. */
  sandbox?: Sandbox;
  /** Лимит символов результата для модели (с учётом подсказок). */
  outputLimit?: number;
  /** Куда сбрасывать полный вывод, если он обрезан; read_file может читать оттуда. */
  spillDir?: string;
  /** Копии вложений пользователя (P4-07): читать может и bash, менять — никто. */
  attachmentDir?: string;
  /** Подмножество инструментов (порядок всё равно фиксированный). */
  enabled?: string[];
  bashTimeoutMs?: number;
  /** Старый хук одобрений (без правил); при `permissions` не используется. */
  approval?: (call: ToolInvocation, ctx: Omit<ToolContext, "onOutput">) => ApprovalAction | null;
  /** Правила allow/ask/deny для папки треда (P2-04); читаются на каждый вызов. */
  permissions?: (cwd: string) => PermissionRule[];
  /** Куда сохранять «всегда» (`config.json` в этой папке); null — только на сессию. */
  permissionHome?: string | null;
  /**
   * Файловые инструменты в воркере под Seatbelt (D-043). По умолчанию — да, если песочница bash —
   * Seatbelt; иначе в процессе хоста.
   */
  fileWorker?: boolean;
  /** Папка Python-окружения для чтения документов (P4-02); его может ещё не быть. */
  documentsEnv?: string;
  /** Видит ли модель картинки; false — read_file объяснит отказ. По умолчанию — да. */
  vision?: boolean | (() => boolean | undefined);
  /** Программа LibreOffice для просмотра Office-файлов (P4-04); null — не использовать. По умолчанию — ищем сами. */
  soffice?: string | null;
  /** Куда складывать уменьшенные копии картинок (P4-03). По умолчанию — во временной папке. */
  imageDir?: string;
  /** Где хранить расшифровки звука (P4-05). По умолчанию — во временной папке. */
  transcriptDir?: string;
}

export interface ToolHostHandle extends ToolHostLike {
  permission?(call: ToolInvocation, ctx: Omit<ToolContext, "onOutput">): PermissionCheck;
  remember?(rule: string, ctx: Omit<ToolContext, "onOutput">): void;
  /** Закрыть воркеры. */
  dispose(): void;
  /** Где выполняются файловые инструменты (для карточки и диагностики). */
  readonly fileSandbox: "seatbelt-worker" | "in-process";
}

/** Набор ядровых инструментов в форме `ToolHost` для `@harness/core`. */
export function createToolHost(opts: ToolHostOptions = {}): ToolHostHandle {
  const enabled = opts.enabled ? new Set(opts.enabled) : null;
  const defs = CORE_TOOLS.filter((d) => !enabled || enabled.has(d.name));
  const byName = new Map(defs.map((d) => [d.name, d]));
  const schemas = defs.map(toolSchema);
  const sandbox = opts.sandbox ?? defaultSandbox();
  const limit = opts.outputLimit ?? DEFAULT_OUTPUT_LIMIT;
  const bashTimeoutMs = opts.bashTimeoutMs ?? 120_000;
  const useWorker = opts.fileWorker ?? sandbox.kind === "seatbelt";
  // модель могут сменить на ходу, поэтому про картинки спрашиваем на каждом вызове
  const documentsNow = () => {
    const vision = typeof opts.vision === "function" ? opts.vision() : opts.vision;
    return {
      ...(opts.documentsEnv ? { documentsEnv: opts.documentsEnv } : {}),
      ...(vision !== undefined ? { vision } : {}),
    };
  };
  const imageDir = opts.imageDir ?? join(tmpdir(), "harness-images");
  const readRoots = [opts.spillDir, opts.attachmentDir].filter((p) => p !== undefined);
  let pool: FileWorkerPool | null = null;
  const workers = () =>
    (pool ??= new FileWorkerPool({
      seatbelt: sandbox.kind === "seatbelt",
      readAllow: [...readRoots, opts.documentsEnv].filter((p) => p !== undefined),
    }));

  const host: ToolHostHandle = {
    fileSandbox: useWorker ? "seatbelt-worker" : "in-process",
    dispose: () => pool?.dispose(),
    schemas: () => schemas,
    async execute(call, ctx) {
      const def = byName.get(call.name);
      if (!def) {
        return {
          content: `Нет инструмента «${call.name}». Доступны: ${[...byName.keys()].join(", ")}.`,
          isError: true,
          metadata: { invalidArgs: true },
        };
      }
      const parsed = def.params.safeParse(call.args);
      if (!parsed.success) {
        return { content: describeIssues(def, parsed.error), isError: true, metadata: { invalidArgs: true } };
      }
      let outcome: ToolOutcome;
      const documents = documentsNow();
      try {
        const view =
          def.name === "read_file" && parsed.data.view === true && isDocument(String(parsed.data.path));
        if (view) {
          // не в воркере: конвертеру нужна своя временная папка, а Quick Look не запускается в чужой песочнице
          const ws = await Workspace.open(ctx.cwd, readRoots);
          outcome = await viewDocument(String(parsed.data.path), Number(parsed.data.offset), {
            ws,
            sandbox,
            signal: ctx.signal,
            ...documents,
            ...(opts.soffice !== undefined ? { soffice: opts.soffice } : {}),
          });
        } else if (def.name === "read_file" && isMedia(String(parsed.data.path))) {
          const ws = await Workspace.open(ctx.cwd, readRoots);
          const range = { offset: Number(parsed.data.offset), limit: Number(parsed.data.limit) };
          const path = String(parsed.data.path);
          outcome = await (isVideo(path) ? readVideo : readAudio)(path, range, {
            ws,
            sandbox,
            signal: ctx.signal,
            threadId: ctx.threadId,
            onOutput: ctx.onOutput,
            dir: opts.transcriptDir ?? join(tmpdir(), "harness-transcripts"),
            ...documents,
          });
        } else if (useWorker && FILE_TOOL_NAMES.has(def.name)) {
          outcome = await workers().run(
            rootOf(ctx.cwd),
            {
              name: def.name,
              args: parsed.data,
              cwd: ctx.cwd,
              readRoots,
              ...documents,
            },
            ctx.signal,
          );
        } else {
          const ws = await Workspace.open(ctx.cwd, readRoots);
          outcome = await def.run(parsed.data, {
            ...ctx,
            ws,
            sandbox,
            bashTimeoutMs,
            ...documents,
            ...(opts.attachmentDir ? { readAllow: [opts.attachmentDir] } : {}),
          });
        }
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        if (e instanceof ToolError) return { content: e.message, isError: true };
        const err = e as NodeJS.ErrnoException;
        const code = err.code === "EACCES" || err.code === "EPERM" ? " (нет прав)" : "";
        return { content: `Ошибка ${call.name}${code}: ${err.message}`, isError: true };
      }
      const { rawImages, ...rest } = outcome;
      return {
        ...rest,
        content: await fit(outcome.content, call, limit, opts.spillDir),
        ...(rawImages?.length
          ? { images: await Promise.all(rawImages.map((im) => saveImage(im, imageDir))) }
          : {}),
      };
    },
  };
  if (opts.permissions) {
    const rules = opts.permissions;
    host.permission = (call, ctx) => checkPermission(call, ctx.cwd, rules(ctx.cwd));
    host.remember = (rule, ctx) => {
      const parsed = parseRuleKey(rule);
      if (parsed && opts.permissionHome)
        saveAlways(opts.permissionHome, ctx.cwd, parsed.permission, parsed.pattern);
    };
  } else if (opts.approval) host.approval = opts.approval;
  return host;
}

const isMedia = (path: string) => isAudio(path) || isVideo(path);

/** Ключ пула — realpath папки: /var и /private/var — один воркер. */
function rootOf(cwd: string): string {
  try {
    return realpathSync(cwd);
  } catch {
    return cwd;
  }
}

/** Имя — хэш содержимого: повторное чтение той же картинки места не занимает. */
export async function saveImage(im: RawImage, dir: string): Promise<ImageRef> {
  const bytes = Buffer.from(im.data, "base64");
  const file = join(dir, `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.jpg`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(file, bytes, { mode: 0o600 });
  return { file, width: im.width, height: im.height, tokens: imageTokens(im.width, im.height) };
}

/** Обрезка голова + хвост; полный текст — в файл, путь — модели (OpenCode tools.md). */
async function fit(content: string, call: ToolInvocation, limit: number, spillDir?: string): Promise<string> {
  if (content.length <= limit) return content;
  if (!spillDir) return truncateToFit(content, limit);
  await mkdir(spillDir, { recursive: true });
  const file = join(
    spillDir,
    `${call.name}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}.txt`,
  );
  await writeFile(file, content, "utf8");
  return truncateToFit(content, limit, `\n[полный вывод: ${file} — читай read_file с offset]`);
}
