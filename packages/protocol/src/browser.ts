import { z } from "zod";

/**
 * Браузер агента (P5-02, D-082). Страницы живут в приложении, вся логика — в packages/browser на
 * стороне демона. Приложение исполняет только эти команды Chromium и передаёт только эти события:
 * куки, файлы, чужие вкладки и окно самого приложения через этот канал недоступны.
 */
export const BrowserCommand = z.enum([
  "Page.enable",
  "Page.navigate",
  "Page.stopLoading",
  "Page.setLifecycleEventsEnabled",
  "Page.createIsolatedWorld",
  "Page.handleJavaScriptDialog",
  "DOM.enable",
  "DOM.describeNode",
  "Runtime.evaluate",
  "Target.setAutoAttach",
  "Emulation.setFocusEmulationEnabled",
]);
export type BrowserCommand = z.infer<typeof BrowserCommand>;

export const BrowserTabId = z.string().min(1);

/** `Host.*` — события самого приложения, остальные — Chromium. */
export const BrowserEventName = z.enum([
  "Page.frameNavigated",
  "Page.lifecycleEvent",
  "Page.javascriptDialogOpening",
  "Target.attachedToTarget",
  "Target.detachedFromTarget",
  /** Ответ сервера на главную страницу: { url, status }. */
  "Host.navigated",
  /** Вместо страницы пришёл файл, он не сохранён: { url, name, type }. */
  "Host.download",
  /** Запрос страницы к локальному адресу отменён (P5-04): { url, type }. */
  "Host.blocked",
  /** Вкладки больше нет: { reason }. */
  "Host.closed",
]);
export type BrowserEventName = z.infer<typeof BrowserEventName>;

export const BrowserEvent = z.object({
  tab: BrowserTabId,
  name: BrowserEventName,
  params: z.record(z.string(), z.unknown()),
  session: z.string().optional(),
});
export type BrowserEvent = z.infer<typeof BrowserEvent>;

/**
 * Почему приложение откажется исполнить команду, хотя она в списке; null — исполнит. Чужой скрипт
 * в самой странице не запускаем: только в изолированной среде, где страница его не видит.
 */
export function browserRefusal(method: BrowserCommand, params: Record<string, unknown> = {}): string | null {
  if (method === "Page.navigate" && !/^https?:\/\//i.test(String(params.url)))
    return "Открываются только адреса http и https";
  if (method === "Runtime.evaluate" && typeof params.contextId !== "number")
    return "Скрипт — только в изолированной среде";
  return null;
}
