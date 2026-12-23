import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, existsSync, rmSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import {
  checkSource,
  documentsProject,
  envPython,
  MAX_IMAGES,
  NO_VISION,
  type PageImage,
  shellQuote,
} from "./documents.js";
import { runCommand } from "./exec.js";
import type { Sandbox } from "./sandbox.js";
import { agentTemp } from "./temp.js";
import { ToolError, type ToolOutcome } from "./types.js";
import type { Workspace } from "./workspace.js";

/**
 * Документ глазами читателя (P4-04, D-073): страницы картинками, чтобы агент проверил оформление.
 * PDF рисуем сами; Office переводит в PDF LibreOffice, без него первую страницу даёт Quick Look.
 * Каждый просмотр — в своей временной папке: ни агент, ни другой документ в неё не попадут.
 */
const SOFFICE = "/Applications/LibreOffice.app/Contents/MacOS/soffice";
const CONVERT_MS = 120_000;
const QUICKLOOK_MS = 30_000;
const RENDER_MS = 90_000;
const SIDE = 1536;

export interface ViewOptions {
  ws: Workspace;
  sandbox: Sandbox;
  signal: AbortSignal;
  documentsEnv?: string;
  vision?: boolean;
  soffice?: string | null;
}

export async function viewDocument(raw: string, first: number, o: ViewOptions): Promise<ToolOutcome> {
  if (o.vision === false)
    throw new ToolError(`${NO_VISION} Проверь документ без view: текст и структура читаются.`);
  const path = await o.ws.resolve(raw, "read");
  const st = await stat(path).catch(() => null);
  if (!st?.isFile()) throw new ToolError(`Файл не найден: ${raw}. Найди его через glob или list_dir.`);
  const shown = o.ws.show(path);
  const env = checkSource(
    { path, shown, size: st.size, mtimeMs: st.mtimeMs },
    o.documentsEnv,
    "Просмотр документов",
  );

  const key = `view:${randomUUID()}`;
  const temp = agentTemp(key);
  const run = async (command: string, timeoutMs: number, readAllow: string[] = []) => {
    const r = await runCommand({
      command,
      cwd: temp.temp,
      sandbox: o.sandbox,
      timeoutMs,
      tempKey: key,
      signal: o.signal,
      readAllow,
    });
    o.signal.throwIfAborted();
    return r;
  };
  try {
    const ext = extname(path).toLowerCase();
    // копию делает песочница: подменённая ссылка на чужой файл не откроется
    const source = join(temp.temp, `source${ext}`);
    const copied = await run(`/bin/cp ${shellQuote(path)} ${shellQuote(source)}`, 30_000, [o.ws.root, path]);
    if (copied.code !== 0) throw new ToolError(`Не удалось открыть ${shown}.`);

    let page = source;
    let firstOnly = false;
    let why = "";
    if (ext !== ".pdf") {
      const pdf = join(temp.temp, "source.pdf");
      const soffice = o.soffice === undefined ? (existsSync(SOFFICE) ? SOFFICE : null) : o.soffice;
      // сокет LibreOffice — в текущей (своей) папке: /tmp закрыт, а полный путь длиннее предела в 104 байта (BUG-031)
      if (soffice)
        await run(
          `HOME="$TMPDIR" OSL_SOCKET_PATH=. ${shellQuote(soffice)} -env:UserInstallation="file://$TMPDIR/profile" --headless --norestore --convert-to pdf --outdir "$TMPDIR" ${shellQuote(source)}`,
          CONVERT_MS,
          [soffice.includes(".app/") ? soffice.replace(/\.app\/.*$/, ".app") : dirname(soffice)],
        );
      if (existsSync(pdf)) page = pdf;
      else {
        firstOnly = true;
        why = soffice ? "LibreOffice не смог открыть файл" : "Без LibreOffice";
        page = await quickLook(source, temp.temp, o.signal);
      }
    }
    if (firstOnly && first > 1)
      throw new ToolError(
        `${why}: видна только первая страница. Остальное проверь по тексту: read_file без view.`,
      );

    const answer = join(temp.temp, "answer.json");
    const script = join(documentsProject(), "read_document.py");
    const r = await run(
      `${[envPython(env), "-I", "-B", script, page, "--view", String(first), String(MAX_IMAGES)].map(shellQuote).join(" ")} > ${shellQuote(answer)}`,
      RENDER_MS,
      [env, documentsProject()],
    );
    const { images, total, error } = await readAnswer<{
      images?: PageImage[];
      total?: number | null;
    }>(answer, r.output, "показать документ");
    if (error !== undefined) throw new ToolError(error);
    if (!images?.length) throw new ToolError("В документе нет страниц.");
    const last = first + images.length - 1;
    const pages = images.length > 1 ? `страницы ${first}–${last}` : `страница ${first}`;
    const head = firstOnly
      ? `[${basename(path)}: первая страница, вид приблизительный: рамки таблиц, шрифты и размеры могут отличаться от Word, Excel и PowerPoint, по ним файл не правь. ${why}: остальные страницы не показать]`
      : `[${basename(path)}: ${pages} из ${total}]`;
    const more = total && last < total ? `\n… Дальше: view: true, offset=${last + 1}` : "";
    return {
      content: head + more,
      metadata: { path: shown, view: { from: first, to: last, total: firstOnly ? null : total } },
      rawImages: images.map(({ data, width, height }) => ({ data, width, height })),
    };
  } finally {
    rmSync(temp.temp, { recursive: true, force: true });
    rmSync(temp.cache, { recursive: true, force: true });
  }
}

/** Quick Look включает собственную песочницу macOS и внутри нашей не стартует; получает только копию файла. */
function quickLook(source: string, out: string, signal: AbortSignal): Promise<string> {
  const png = join(out, `${basename(source)}.png`);
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/qlmanage",
      ["-t", "-s", String(SIDE), "-o", out, source],
      { cwd: "/", timeout: QUICKLOOK_MS, killSignal: "SIGKILL", signal },
      () => {
        if (signal.aborted) reject(signal.reason);
        else if (existsSync(png)) resolve(png);
        else
          reject(
            new ToolError(
              "Не удалось показать документ картинкой: нужен LibreOffice. Проверь содержимое через read_file без view.",
            ),
          );
      },
    );
  });
}

/** Ответ скрипта из временной папки. */
export async function readAnswer<T>(
  file: string,
  output: string,
  what: string,
): Promise<T & { error?: string }> {
  try {
    // файл писал разбор чужого документа: ссылку вместо него не открываем
    const fh = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      return JSON.parse(await fh.readFile("utf8"));
    } finally {
      await fh.close();
    }
  } catch {
    throw new ToolError(`Не удалось ${what}: ${output.trim().slice(-300) || "нет ответа"}`);
  }
}
