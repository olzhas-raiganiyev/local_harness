import type { ReasoningEffort, Thread, ThreadInfo, TokenUsage } from "@harness/protocol";

/** Подписи для человека: время, длительность, имена. Чистые функции. */

export function plural(n: number, one: string, few: string, many: string): string {
  const d = Math.abs(n) % 100;
  const u = d % 10;
  if (d > 10 && d < 20) return `${n} ${many}`;
  return `${n} ${u === 1 ? one : u >= 2 && u <= 4 ? few : many}`;
}

/** 8 с · 1 мин 12 с · 2 ч 5 мин. */
export function duration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} мин ${s % 60} с` : `${m} мин`;
  return m % 60 ? `${Math.floor(m / 60)} ч ${m % 60} мин` : `${Math.floor(m / 60)} ч`;
}

/** 840 · 1,2 тыс. · 128 тыс. · 1,4 млн. */
export function amount(n: number): string {
  const short = (x: number) => (x < 100 ? Math.round(x * 10) / 10 : Math.round(x)).toLocaleString("ru");
  if (n < 1000) return String(n);
  return n < 999_500 ? `${short(n / 1000)} тыс.` : `${short(n / 1_000_000)} млн`;
}

export const usageText = (u: TokenUsage): string =>
  `токены: ${amount(u.read)} прочитано, ${amount(u.written)} написано`;

/** 25 ток/с; медленнее десяти — с десятыми. */
export const speedText = (perSecond: number): string =>
  `${(perSecond < 10 ? Math.round(perSecond * 10) / 10 : Math.round(perSecond)).toLocaleString("ru")} ток/с`;

/** Средняя скорость, с которой модель писала ответ; по паре слов её не посчитать. */
export function averageSpeed(u: TokenUsage | undefined): number | undefined {
  return u?.writeMs && u.writeMs >= 300 && u.written >= 10 ? (u.written / u.writeMs) * 1000 : undefined;
}

/** Режимы рассуждений словами: название, подпись на кнопке, пояснение в меню. */
export const EFFORTS: Record<ReasoningEffort, { label: string; chip: string; hint: string }> = {
  none: { label: "Выключены", chip: "Рассуждения", hint: "отвечает сразу — быстрее всего" },
  minimal: { label: "Минимальные", chip: "Думает чуть-чуть", hint: "пара мыслей перед ответом" },
  low: { label: "Короткие", chip: "Думает коротко", hint: "немного думает перед каждым шагом" },
  medium: { label: "Средние", chip: "Думает средне", hint: "когда задача с подвохом" },
  high: { label: "Долгие", chip: "Думает долго", hint: "для трудных задач, заметно медленнее" },
  xhigh: { label: "Максимальные", chip: "Думает максимум", hint: "для самых трудных, медленнее всего" },
};

/** Подробности под курсором: почему «отправлено» намного больше, чем «прочитано». */
export function usageTitle(u: TokenUsage): string {
  const n = (x: number) => x.toLocaleString("ru");
  return [
    `Прочитано нового: ${n(u.read)}`,
    `Написано моделью: ${n(u.written)}`,
    `Отправлено всего: ${n(u.sent)} — каждый шаг повторяет весь разговор, но повтор модель берёт из памяти`,
    ...(u.writeMs
      ? [`Модель писала: ${duration(u.writeMs)} — остальное чтение, инструменты и ожидание`]
      : []),
  ].join("\n");
}

/** Время в списке: сегодня — часы, дальше «вчера», «19 дек», прошлые годы — с годом. */
export function when(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days <= 0) return d.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });
  if (days === 1) return "вчера";
  return d
    .toLocaleDateString("ru", {
      day: "numeric",
      month: "short",
      ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    })
    .replace(".", "");
}

/** qwen/qwen3.8-27b → «Qwen3.8 27B». */
export function modelName(key: string): string {
  return (key.split("/").pop() ?? key)
    .split("-")
    .map((w, i) => (/^a?\d+b$/i.test(w) ? w.toUpperCase() : i ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

export const baseName = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

/** Папка пользователя: у треда в отдельной ветке cwd — служебная копия, а не она. */
export function folderOf(t: Thread): string {
  const w = t.worktree;
  return w ? (w.subdir ? `${w.repo}/${w.subdir}` : w.repo) : t.cwd;
}

/** ~/Проекты/сайт; длинный путь — только последние две папки. */
export function shortFolder(path: string): string {
  const p = path.replace(/^\/Users\/[^/]+/, "~");
  const parts = p.split("/");
  return parts.length > 4 ? `…/${parts.slice(-2).join("/")}` : p;
}

export function titleFrom(text: string, max = 60): string {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:—-]+$/, "")}…`;
}

/** Старые треды названы по папке: в списке, сгруппированном по папкам, это ничего не говорит. */
export function threadTitle(t: Thread, info?: ThreadInfo): string {
  const generic = t.title === baseName(folderOf(t)) || t.title === "Новый тред";
  return generic && info?.preview ? titleFrom(info.preview) : t.title;
}

export interface ThreadGroup {
  folder: string;
  name: string;
  threads: Thread[];
}

/** Порядок папок — по самому свежему треду; список уже отсортирован сервером. */
export function groupThreads(threads: Thread[]): ThreadGroup[] {
  const groups = new Map<string, ThreadGroup>();
  for (const t of threads) {
    const folder = folderOf(t);
    const g = groups.get(folder) ?? { folder, name: baseName(folder), threads: [] };
    g.threads.push(t);
    groups.set(folder, g);
  }
  return [...groups.values()];
}
