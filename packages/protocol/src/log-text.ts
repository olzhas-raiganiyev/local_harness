import type { LogActionName, LogBody, LogEntry, LogMessage } from "./log.js";
import { modelName } from "./names.js";

/** Записи журнала словами: одни и те же в окне и в сохранённом файле. */

const num = (n: number) => Math.round(n).toLocaleString("ru");
const seconds = (ms: number) =>
  ms < 60_000
    ? `${(Math.round(ms / (ms < 10_000 ? 100 : 1000)) / (ms < 10_000 ? 10 : 1)).toLocaleString("ru")} с`
    : `${Math.floor(ms / 60_000)} мин ${Math.round((ms % 60_000) / 1000)} с`;

const ACTIONS: Record<LogActionName, string> = {
  start: "Новый чат",
  send: "Отправлено сообщение",
  edit: "Сообщение изменено и отправлено заново",
  stop: "Ход остановлен",
  rewind: "Возврат к сообщению",
  fork: "Новый чат из этого места",
  archive: "Чат убран в архив",
  approval: "Ответ на разрешение",
  answer: "Ответ на вопрос агента",
  model: "Смена модели",
  mode: "Режим",
  web: "Интернет",
  effort: "Рассуждения",
  memory: "Память изменена вручную",
  memoryUndo: "Правка памяти отменена",
  memoryRevert: "Память возвращена к прежней правке",
  revertFiles: "Файлы возвращены к состоянию до хода",
  worktree: "Отдельная ветка",
  schedule: "Расписание",
  scheduleRun: "Запуск задачи",
};

const VALUES: Partial<Record<LogActionName, Record<string, string>>> = {
  send: { steer: "вдогонку идущему ходу" },
  approval: {
    accept: "разрешено один раз",
    acceptForSession: "разрешено до конца чата",
    acceptAlways: "разрешено всегда",
    decline: "отказано",
    cancel: "отказано, ход остановлен",
  },
  answer: { skipped: "без ответа" },
  mode: { plan: "план", build: "работа" },
  web: { on: "включён", off: "выключен" },
  effort: {
    none: "выключены",
    minimal: "минимальные",
    low: "короткие",
    medium: "средние",
    high: "долгие",
    xhigh: "максимальные",
  },
  memory: { user: "о тебе", memory: "о работе" },
  worktree: { merge: "слита", remove: "удалена", keep: "оставлена" },
  schedule: {
    new: "новая задача",
    edit: "задача изменена",
    on: "задача включена",
    off: "задача выключена",
    remove: "задача удалена",
  },
  scheduleRun: { auto: "по расписанию", hand: "вручную" },
};

const PROBLEMS: Record<string, string> = {
  network: "Сервер модели не отвечает",
  timeout: "Модель не ответила вовремя",
  http: "Сервер модели вернул ошибку",
  protocol: "Сервер модели прислал непонятный ответ",
  stream_interrupted: "Ответ модели оборвался",
  not_loaded: "Модель не загружена",
  other_model: "Чат продолжает другая модель",
  context_overflow: "Переписка не помещается в модель",
  unavailable: "Модель недоступна",
};

const PLACES = {
  core: "Ошибка в работе агента",
  request: "Запрос приложения не выполнен",
  window: "Ошибка в окне",
  browser: "Ошибка браузера агента",
  app: "Ошибка приложения",
} as const;

const FINISH: Record<string, string> = {
  stop: "закончила сама",
  tool_calls: "вызвала инструмент",
  length: "упёрлась в лимит ответа",
  stopped: "остановлена человеком",
};

/** «write_file ×3, bash» — одинаковые вызовы одним словом. */
function callNames(calls: string[]): string {
  const counts = new Map<string, number>();
  for (const c of calls) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(", ");
}

/** Длинный путь в строке списка: важен конец, а не папки до него. */
const shortPath = (text: string) => text.replace(/^\/(?:[^/\n]+\/){3,}(?=[^/\n]+\/[^/\n]+$)/, "…/");

/** Разбор чата идёт без модели-исполнителя, но в журнале он такой же шаг, как инструмент (P6-05). */
export const LEARN_TOOL = "learn";
/** Еженедельная уборка памяти и навыков (P6-06). */
export const TIDY_TOOL = "tidy";

export function logTitle(e: LogEntry): string {
  switch (e.kind) {
    case "start":
      return "Агент запущен";
    case "request": {
      const what = {
        step: "",
        summary: ": сжать переписку",
        memory: ": что сохранить в память",
        learn: ": разбор чата",
        tidy: ": уборка памяти",
      }[e.purpose];
      return `Запрос к ${modelName(e.model)}${what}`;
    }
    case "answer":
      if (e.finish === "stopped") return "Ответ остановлен";
      if (e.finish === "length") return "Ответ оборван: упёрся в лимит";
      return e.calls.length ? `Ответ: вызов ${callNames(e.calls)}` : "Ответ";
    case "problem":
      return PROBLEMS[e.code] ?? "Ошибка модели";
    case "tool":
      if (e.tool === LEARN_TOOL) return "Чат разобран";
      if (e.tool === TIDY_TOOL) return "Память прибрана";
      return e.ok ? e.tool : `${e.tool}: не вышло`;
    case "action": {
      const value =
        e.value && (VALUES[e.action]?.[e.value] ?? (e.action === "model" ? modelName(e.value) : ""));
      const title = `${ACTIONS[e.action]}${value ? `: ${value}` : ""}`;
      return e.refused === undefined ? title : `${title}. Не вышло`;
    }
    case "error":
      return PLACES[e.where];
    case "gap":
      return e.missed ? `Пропущено записей: ${num(e.missed)}` : "Журнал за этот день заполнен";
  }
}

/** Скорость ответа, токенов в секунду; по паре слов её не посчитать. */
export function answerSpeed(e: Extract<LogEntry, { kind: "answer" }>): number | undefined {
  const ms = e.totalMs - (e.firstMs ?? e.totalMs);
  return e.written && e.written >= 10 && ms >= 300 ? (e.written / ms) * 1000 : undefined;
}

/** Главное о записи одной строкой — под названием в списке. */
export function logNote(e: LogEntry): string {
  const parts: (string | false | undefined)[] = [e.helper && "помощник"];
  if (e.kind === "request")
    parts.push(e.step !== undefined && `шаг ${e.step}`, `сообщений ${num(e.messages)}`);
  if (e.kind === "answer") {
    const speed = answerSpeed(e);
    parts.push(
      e.written !== undefined && `токенов ${num(e.written)}`,
      speed !== undefined && `${num(speed)} ток/с`,
      seconds(e.totalMs),
    );
  }
  if (e.kind === "problem") parts.push(e.retry !== undefined && `попытка ${e.retry}, будет ещё одна`);
  if (e.kind === "tool") parts.push(e.ms >= 100 && seconds(e.ms));
  if (e.kind === "start") parts.push(e.model ? modelName(e.model) : "модель не загружена");
  const text = e.kind === "action" && e.refused !== undefined ? e.refused : e.text;
  parts.push(text && shortPath(text.replace(/\s+/g, " ").trim()));
  return parts.filter(Boolean).join(" · ");
}

/** Все сведения о записи: «название — значение». */
export function logFacts(e: LogEntry): [string, string][] {
  const out: [string, string | number | undefined | false][] = [];
  if ("model" in e) out.push(["Модель", e.model]);
  if ("server" in e) out.push(["Адрес", e.server]);
  out.push(["Чат", e.threadTitle ?? e.threadId], ["Шаг", e.step], ["Кто", e.helper && "помощник explore"]);
  switch (e.kind) {
    case "start":
      out.push(["Протокол", e.protocol], ["Оборвано ходов", e.recovered || undefined]);
      break;
    case "request":
      out.push(
        ["Рассуждения", e.effort && VALUES.effort?.[e.effort]],
        ["Сообщений", `${num(e.messages)}, новых ${num(e.fresh)}`],
        ["Инструментов", num(e.tools)],
        ["Размер", `${num(e.chars)} символов`],
        ["Лимит ответа", e.maxTokens && `${num(e.maxTokens)} токенов`],
      );
      break;
    case "answer": {
      const speed = answerSpeed(e);
      out.push(
        ["Почему закончила", e.finish && (FINISH[e.finish] ?? e.finish)],
        ["Прочитано", e.read !== undefined && `${num(e.read)} токенов`],
        ["Из них из кэша", e.cached !== undefined && `${num(e.cached)} токенов`],
        ["Написано", e.written !== undefined && `${num(e.written)} токенов`],
        ["На рассуждения", e.thought !== undefined && `${num(e.thought)} токенов`],
        ["До первого слова", e.firstMs !== undefined && seconds(e.firstMs)],
        ["Весь ответ", seconds(e.totalMs)],
        ["Скорость", speed !== undefined && `${num(speed)} ток/с`],
      );
      break;
    }
    case "problem":
      out.push(
        ["Вид ошибки", e.status ? `${e.code} ${e.status}` : e.code],
        ["Попытка", e.retry !== undefined && `${e.retry}, будет ещё одна`],
      );
      break;
    case "tool":
      out.push(["Сколько шло", seconds(e.ms)], ["Итог", e.ok ? "выполнено" : "не вышло"]);
      break;
    case "action":
      if (e.action === "model" || (e.value && !VALUES[e.action]?.[e.value])) out.push(["Выбрано", e.value]);
      out.push(["Не вышло", e.refused]);
      break;
  }
  return out.flatMap(([k, v]) => (v === undefined || v === false || v === "" ? [] : [[k, String(v)]]));
}

const ROLES: Record<string, string> = {
  system: "Правила агента",
  user: "Человек",
  assistant: "Модель",
  tool: "Результат инструмента",
};
export const roleName = (role: string): string => ROLES[role] ?? role;

/** Аргументы вызова читаемо; не JSON — как есть. */
export function prettyArguments(raw: string): string {
  try {
    const args = JSON.parse(raw) as Record<string, unknown>;
    if (!args || typeof args !== "object" || Array.isArray(args)) return raw;
    return Object.entries(args)
      .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v, null, 2)}`)
      .join("\n");
  } catch {
    return raw;
  }
}

function messageText(m: LogMessage): string {
  return [
    `[${roleName(m.role)}]`,
    m.text,
    ...(m.calls ?? []).map((c) => `→ ${c.name}\n${prettyArguments(c.arguments)}`),
    ...(m.files ?? []).map((f) => `картинка: ${f}`),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Запись целиком текстом. `known` — сколько первых сообщений запроса уже было в файле выше. */
export function logText(e: LogEntry, body: LogBody, known = 0): string {
  const part = (name: string, text: string | undefined) => (text ? `${name}:\n${text}` : "");
  const messages = body.messages ?? [];
  return [
    `── ${new Date(e.at).toLocaleString("ru")} · ${logTitle(e)}`,
    ...logFacts(e).map(([k, v]) => `${k}: ${v}`),
    known ? `(первые сообщения, ${num(known)}, — в записях выше)` : "",
    ...messages.slice(known).map(messageText),
    part("Рассуждения модели", body.reasoning),
    part("Текст", body.text),
    ...(body.calls ?? []).map((c) => part(`Вызов ${c.name}`, prettyArguments(c.arguments) || "—")),
    part("Аргументы", body.arguments && prettyArguments(body.arguments)),
    part("Результат", body.output),
    part("Файлы", body.files?.join("\n")),
    part("Где случилось", body.stack),
  ]
    .filter(Boolean)
    .join("\n");
}
