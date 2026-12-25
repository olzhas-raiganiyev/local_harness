import { cpSync, existsSync } from "node:fs";
import { join } from "node:path";
import { APP_NAME } from "@harness/protocol";

/** Так приложение называлось до D-089. */
const OLD_NAME = "Local Harness";

/**
 * Тема, ширина панелей и черновики лежат в папке с именем приложения. После переименования берём их из
 * старой — один раз; старую не трогаем, чтобы прежняя сборка тоже открывалась.
 */
export function keepSettings(appData: string, userData: string): void {
  // своя папка: сборка для разработки, проверки, --user-data-dir
  if (userData !== join(appData, APP_NAME)) return;
  const [from, to] = [OLD_NAME, APP_NAME].map((name) => join(appData, name, "Local Storage")) as [
    string,
    string,
  ];
  if (existsSync(to) || !existsSync(from)) return;
  try {
    cpSync(from, to, { recursive: true });
  } catch (e) {
    // без старых настроек приложение тоже работает
    console.warn("настройки окна не перенесены:", e);
  }
}
