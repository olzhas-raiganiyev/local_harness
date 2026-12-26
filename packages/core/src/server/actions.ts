import type { ClientMethod, ClientResult, LogActionName, LogBody } from "@harness/protocol";
import type { LogWho } from "../journal.js";

/** Действие человека для журнала (U-06). */
export interface Acted {
  action: LogActionName;
  who: LogWho;
  value?: string;
  text?: string;
  body?: LogBody;
}

/** Методы, которыми окно передаёт действия человека; остальные только читают. */
const ACTIONS: Partial<Record<ClientMethod, LogActionName>> = {
  "thread/start": "start",
  "thread/fork": "fork",
  "thread/rewind": "rewind",
  "thread/archive": "archive",
  "thread/setMode": "mode",
  "thread/setWeb": "web",
  "thread/setEffort": "effort",
  "thread/worktree": "worktree",
  "turn/start": "send",
  "turn/interrupt": "stop",
  "model/use": "model",
  "memory/write": "memory",
  "memory/undo": "memoryUndo",
  "memory/revert": "memoryRevert",
  "skills/write": "memory",
  "review/revert": "revertFiles",
  "schedule/save": "schedule",
  "schedule/setEnabled": "schedule",
  "schedule/remove": "schedule",
  "schedule/run": "scheduleRun",
};

/** `raw` — параметры, как их прислало окно: при отказе они могли и не пройти проверку. */
export function actionOf(method: ClientMethod, raw: unknown, result?: unknown): Acted | undefined {
  const action = ACTIONS[method];
  if (!action) return undefined;
  const p = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  // посмотреть, сколько изменений в ветке, — не действие
  if (method === "thread/worktree" && p.action === "status") return undefined;
  const s = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : undefined);
  const thread = (result as Partial<ClientResult<"thread/start">> | undefined)?.thread;
  const task = (result as Partial<ClientResult<"schedule/save">> | undefined)?.schedule;
  const turnId = (result as Partial<ClientResult<"turn/start">> | undefined)?.turnId ?? s("turnId");
  const started = (result as Partial<ClientResult<"schedule/run">> | undefined)?.threadId;
  const threadId = thread?.id ?? started ?? s("threadId");
  const files = Array.isArray(p.attachments) ? p.attachments.map(String) : [];
  const text = {
    start: s("cwd"),
    send: s("text"),
    rewind: (result as Partial<ClientResult<"thread/rewind">> | undefined)?.text,
    memory: s("text"),
    revertFiles: Array.isArray(p.paths) ? p.paths.join("\n") : undefined,
    schedule: s("title") ?? task?.title,
    scheduleRun: task?.title,
  }[action as string];
  const value = {
    // «в очередь» — обычная отправка, отдельно отмечаем только сказанное вдогонку
    send: p.mode === "steer" ? "steer" : undefined,
    mode: s("mode"),
    web: p.on === true ? "on" : "off",
    effort: s("effort"),
    worktree: s("action"),
    model: s("key"),
    memory: s("target") ?? s("name"),
    memoryUndo: p.id === undefined ? undefined : String(p.id),
    memoryRevert: p.id === undefined ? undefined : String(p.id),
    schedule:
      method === "schedule/save"
        ? p.id === undefined
          ? "new"
          : "edit"
        : method === "schedule/remove"
          ? "remove"
          : p.on === true
            ? "on"
            : "off",
    scheduleRun: "hand",
  }[action as string];
  return {
    action,
    who: { ...(threadId ? { threadId } : {}), ...(turnId ? { turnId } : {}) },
    ...(value ? { value } : {}),
    ...(text ? { text } : {}),
    body: {
      ...(task && text ? { text: task.text } : text ? { text } : {}),
      ...(files.length ? { files } : {}),
    },
  };
}
