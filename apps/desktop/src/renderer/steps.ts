import type { ApprovalAction, Item } from "@harness/protocol";
import { fileName, shortPaths } from "./attachments.js";
import { plural } from "./format.js";
import type { IconName } from "./icons.js";

type ToolCall = Extract<Item, { type: "toolCall" }>;

/** Шаг агента словами: «Прочитал · Цены.xlsx · 46 строк». */
export interface StepView {
  icon: IconName;
  verb: string;
  target: string;
  note: string;
}

/** Инструмент → значок и глагол: идёт, сделано, не вышло. */
const TOOLS: Record<string, [IconName, string, string, string]> = {
  read_file: ["doc", "Читает", "Прочитал", "прочитать"],
  write_file: ["code", "Пишет", "Записал", "записать"],
  edit_file: ["code", "Меняет", "Изменил", "изменить"],
  bash: ["term", "Выполняет", "Выполнил", "выполнить"],
  grep: ["search", "Ищет", "Искал", "найти"],
  glob: ["search", "Ищет файлы", "Искал файлы", "найти файлы"],
  list_dir: ["folder", "Смотрит папку", "Посмотрел папку", "открыть папку"],
  todo: ["list", "Обновляет план", "Обновил план", "обновить план"],
  task: ["eye", "Изучает", "Изучил", "изучить"],
  memory: ["book", "Запоминает", "Обновил память", "запомнить"],
  session_search: ["search", "Ищет в прошлых тредах", "Искал в прошлых тредах", "найти в прошлых тредах"],
  web_search: ["globe", "Ищет в интернете", "Искал в интернете", "найти в интернете"],
  web_fetch: ["globe", "Читает страницу", "Прочитал страницу", "прочитать страницу"],
  browser: ["globe", "Действует на сайте", "Действовал на сайте", "выполнить действие на сайте"],
  skill_view: ["book", "Открывает навык", "Открыл навык", "открыть навык"],
  skill_manage: ["book", "Сохраняет навык", "Сохранил навык", "сохранить навык"],
};

/** То же для действий на сайтах (P5-05): инструмент один, а дела разные. */
const SITE_ACTIONS: Record<string, [string, string, string]> = {
  open: ["Открывает сайт", "Открыл сайт", "открыть сайт"],
  read: ["Смотрит страницу", "Посмотрел страницу", "посмотреть страницу"],
  click: ["Нажимает", "Нажал", "нажать"],
  type: ["Заполняет поле", "Заполнил поле", "заполнить поле"],
  select: ["Выбирает", "Выбрал", "выбрать"],
  scroll: ["Листает страницу", "Пролистал страницу", "пролистать страницу"],
  back: ["Возвращается назад", "Вернулся назад", "вернуться назад"],
  screenshot: ["Смотрит снимок страницы", "Посмотрел снимок страницы", "сделать снимок страницы"],
  download: ["Скачивает файл", "Скачал файл", "скачать файл"],
};

export function toolArgs(item: ToolCall): Record<string, unknown> {
  try {
    const a: unknown = JSON.parse(item.arguments);
    return a && typeof a === "object" ? (a as Record<string, unknown>) : {};
  } catch {
    return {}; // аргументы ещё приходят
  }
}

/** «https://www.site.kz/ceny?x=1» → «site.kz/ceny»: что за страница, видно и так. */
function shortAddress(url: string): string {
  const u = URL.parse(url);
  if (!u) return url;
  let path = u.pathname;
  try {
    path = decodeURI(path);
  } catch {}
  return u.host.replace(/^www\./, "") + path.replace(/\/$/, "");
}

export function describeStep(item: ToolCall): StepView {
  const a = toolArgs(item);
  const m = item.metadata ?? {};
  const [icon, ...words] = TOOLS[item.tool] ?? ["code", "Вызывает", "Вызвал", "вызвать"];
  const [doing, did, fail] = (item.tool === "browser" && SITE_ACTIONS[String(a.action)]) || words;
  const live = item.status === "pending" || item.status === "running";
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  const n = (v: unknown) => (typeof v === "number" ? v : null);
  let verb = live ? doing : item.status === "failed" ? `Не удалось ${fail}` : did;
  if (item.tool === "write_file" && item.status === "completed" && m.created === true) verb = "Создал";
  let target = "";
  switch (item.tool) {
    case "bash":
      target = shortPaths(s(a.command)).split("\n")[0] ?? "";
      break;
    case "grep":
    case "glob":
      target = s(a.pattern) && `«${s(a.pattern)}»`;
      break;
    case "session_search":
    case "web_search":
      target = s(a.query) && `«${s(a.query)}»`;
      break;
    case "web_fetch":
      target = shortAddress(s(m.url) || s(a.url));
      break;
    case "browser":
      target =
        a.action === "download"
          ? fileName(s(m.file) || s(a.file) || s(a.url))
          : a.action === "select"
            ? s(a.text) && `«${s(a.text)}»`
            : s(m.target)
              ? `«${s(m.target)}»`
              : a.action === "click" || a.action === "type"
                ? ""
                : shortAddress(s(m.url) || s(a.url));
      break;
    case "task":
      target = s(a.description);
      break;
    case "todo":
      break;
    case "read_file":
    case "write_file":
    case "edit_file":
    case "list_dir":
      target = fileName(s(a.path).replace(/\/+$/, ""));
      break;
    default:
      target = s(a.name) || (TOOLS[item.tool] ? s(a.text) : item.tool);
  }
  let note = "";
  if (item.status === "completed") {
    const lines = n(m.lines);
    const found = n(m.matches) ?? n(m.count);
    if (item.tool === "read_file" && lines) note = plural(lines, "строка", "строки", "строк");
    else if (item.tool === "list_dir" && n(m.entries) !== null) note = `${n(m.entries)} внутри`;
    else if (found !== null) note = found ? `найдено ${found}` : "ничего не найдено";
  }
  return { icon, verb, target, note };
}

/**
 * Адрес словами: `%20` и `%3B` прячут от глаз то, что в нём уходит (P5-04). Невидимые знаки убраны, а
 * пробелы и пустые строки сжаты: ими можно увести данные за край карточки.
 */
export function plainAddress(url: string): string {
  try {
    return decodeURIComponent(url)
      .replace(/(?!\s)[\p{Cc}\p{Cf}]/gu, "")
      .replace(/\s*\n\s*/g, "\n")
      .replace(/[^\S\n]+/g, " ");
  } catch {
    return url;
  }
}

/** Карточка действия на сайте (P5-05): `browser: отправить форму «Заказать» на site.kz` словами. */
export function siteCard(action: ApprovalAction): { title: string; ok: string } {
  const what = action.summary.replace(/^browser: /, "");
  // первое действие на сайте: согласия хватает до конца чата
  const site = /^действия на (.+)$/.exec(what)?.[1];
  if (site) return { title: `Агент хочет нажимать и заполнять поля на ${site}`, ok: "Да, на этом сайте" };
  const ok = [
    [/^(?:отправить|ввести)/, "Да, отправить"],
    [/^скачать/, "Да, скачать"],
    [/^нажать/, "Да, нажать"],
  ].find(([re]) => (re as RegExp).test(what))?.[1] as string | undefined;
  return { title: `Агент хочет ${what}`, ok: ok ?? "Да, подтвердить" };
}

/** Вывод шага для человека: метки вокруг текста с сайта нужны только модели (P5-04). */
export const stepOutput = (item: ToolCall, text: string): string =>
  item.tool === "web_search" || item.tool === "web_fetch" || item.tool === "browser"
    ? text
        .replace(/^<<< текст с сайта, метка \w+\n/, "")
        .replace(/\nконец текста с сайта, метка \w+ >>>\n[^\n]*$/, "")
    : text;

export interface PlanStep {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export function planSteps(item: ToolCall): PlanStep[] {
  const todos = item.metadata?.todos ?? toolArgs(item).todos;
  return Array.isArray(todos)
    ? todos.filter((t): t is PlanStep => typeof t?.content === "string" && typeof t?.status === "string")
    : [];
}
