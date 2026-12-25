import { existsSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  type AudioOptions,
  clock,
  mediaFile,
  mediaScript,
  oneAtATime,
  plainCopy,
  stored,
  type Transcript,
  transcript,
  transcriptLines,
  whisperModel,
} from "./audio.js";
import { envPython, MAX_IMAGES, NO_VISION, PAGE_CHARS } from "./documents.js";
import { type RawImage, ToolError, type ToolOutcome } from "./types.js";

/**
 * Видео для read_file (P4-06, D-075): расшифровка речи и главные кадры одним списком по времени.
 * Кадров — до 30 на видео и до 4 за вызов, поэтому длина записи контекст не переполняет.
 */
export const VIDEO_TYPES = new Set([
  ".mp4",
  ".mov",
  ".m4v",
  ".mkv",
  ".webm",
  ".avi",
  ".mpg",
  ".mpeg",
  ".3gp",
]);
export const isVideo = (path: string) => VIDEO_TYPES.has(extname(path).toLowerCase());

/** Меняется отбор кадров — меняется и имя файла в хранилище. */
const FRAMES = "frames-2";

interface Frame extends RawImage {
  /** Секунда от начала. */
  at: number;
}

interface Frames {
  duration: number;
  frames: Frame[];
  /** Сцен больше предела: взяты самые заметные. */
  skipped: boolean;
}

/** Речь и кадры по времени; строка с кадром стоит перед тем, что говорят на его фоне. */
export function timeline(segments: [number, string][], frames: number[]): { text: string; frame?: number }[] {
  const out: { text: string; frame?: number }[] = [];
  const cuts = [...frames, Number.POSITIVE_INFINITY];
  const speech = (from: number, to: number) =>
    transcriptLines(segments.filter(([at]) => at >= from && at < to)).map((text) => ({ text }));
  out.push(...speech(Number.NEGATIVE_INFINITY, cuts[0] ?? 0));
  for (const [i, at] of frames.entries()) {
    out.push({ text: `[${clock(at)}] <кадр ${i + 1}>`, frame: i });
    out.push(...speech(at, cuts[i + 1] ?? 0));
  }
  return out;
}

export async function readVideo(
  raw: string,
  range: { offset: number; limit: number },
  o: AudioOptions,
): Promise<ToolOutcome> {
  const { path, key } = await mediaFile(raw, o);
  const env = o.documentsEnv;
  if (!env || !existsSync(envPython(env)))
    throw new ToolError(
      "Чтение видео не установлено. Попроси пользователя выполнить в терминале: harness docs install --audio",
    );
  const vision = o.vision !== false;
  const sound = whisperModel(env) !== null;
  if (!vision && !sound)
    throw new ToolError(
      `${NO_VISION} Для звука попроси пользователя выполнить в терминале: harness docs install --audio`,
    );
  const { video, speech } = await oneAtATime(o.signal, async () => {
    const video = await stored<Frames>(join(o.dir, `${key}.${FRAMES}.json`), async () => {
      const f = await mediaScript<Frames>("video_frames.py", path, [], o);
      if (f.error !== undefined) throw new ToolError(f.error);
      return f;
    });
    const none: Transcript = { duration: 0, language: null, segments: [] };
    return { video, speech: sound ? await transcript(path, key, o, "ok") : none };
  });

  const frames = vision ? video.frames : [];
  const rows = timeline(
    speech.segments,
    frames.map((f) => f.at),
  );
  const start = range.offset;
  if (rows.length && start > rows.length)
    throw new ToolError(`В видео ${rows.length} строк, offset=${start} за концом.`);
  const body: string[] = [];
  const images: Frame[] = [];
  let size = 0;
  for (const [i, { text, frame }] of rows.slice(start - 1, start - 1 + range.limit).entries()) {
    const row = `${start + i}\t${text}`;
    if (body.length && size + row.length > PAGE_CHARS) break;
    const image = frame === undefined ? undefined : frames[frame];
    if (image) {
      if (images.length === MAX_IMAGES) break;
      images.push(image);
    }
    body.push(row);
    size += row.length + 1;
  }
  const end = start + body.length - 1;
  const talk = !sound
    ? "звук не расшифрован, нужна команда harness docs install --audio"
    : speech.segments.length
      ? `язык: ${speech.language}`
      : "речи нет";
  const notes = [
    `[Видео ${basename(path)}, ${clock(video.duration)}, ${talk}, ` +
      `${vision ? `кадров: ${frames.length}` : `кадры не показаны: ${NO_VISION}`}, строк: ${rows.length}]`,
    ...body,
  ];
  if (images.length) notes.push(`[Ниже картинками — кадры: ${images.map((f) => clock(f.at)).join(", ")}]`);
  if (end < rows.length)
    notes.push(`… показаны строки ${start}–${end} из ${rows.length}. Дальше: offset=${end + 1}`);
  if (video.skipped && vision)
    notes.push(
      "[Показаны не все сцены. Нужен отрезок подробнее — вырежи его в bash: ffmpeg -ss 600 -t 120 -i видео.mp4 -c copy часть.mp4 — и прочитай]",
    );
  if (speech.segments.length)
    notes.push(
      `[Вся речь без меток времени — в "$TMPDIR/${await plainCopy(speech, key, o.threadId)}": нужна расшифровка файлом — скопируй его в bash]`,
    );
  return {
    content: notes.join("\n"),
    metadata: {
      path: o.ws.show(path),
      video: { duration: video.duration, frames: frames.length, language: speech.language },
      lines: rows.length,
      from: start,
      to: end,
    },
    ...(images.length
      ? { rawImages: images.map(({ data, width, height }) => ({ data, width, height })) }
      : {}),
  };
}
