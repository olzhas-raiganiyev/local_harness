import { app } from "electron";
import { AgentPages } from "./agent-pages.js";
import { BrowserLink } from "./browser-link.js";

/**
 * Страницы агента без окна чата: так браузер запускают evals (P5-02). Адрес, к которому подключиться,
 * — в HARNESS_BROWSER_URL, прокси тестовых сайтов — в HARNESS_BROWSER_PROXY, папка профиля — в
 * HARNESS_BROWSER_DATA: её убирает тот, кто запустил, — Chromium дописывает туда и после выхода.
 */
const url = process.env.HARNESS_BROWSER_URL ?? "";
const proxy = process.env.HARNESS_BROWSER_PROXY || undefined;
app.setPath("userData", process.env.HARNESS_BROWSER_DATA ?? "");
app.dock?.hide();
app.on("window-all-closed", () => {});

// та сторона закрыла канал или её больше нет — процесс не должен остаться висеть
const link = new BrowserLink((emit) => new AgentPages(emit, { proxy }));
void app.whenReady().then(async () => {
  try {
    await link.attach(url);
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    app.exit(1);
  }
  setInterval(() => {
    if (!link.attached) app.quit();
  }, 250);
});
