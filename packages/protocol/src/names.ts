/** Название приложения (D-089). Меняется здесь и в `apps/desktop/scripts/package.mjs`. */
export const APP_NAME = "Tulpar AI";
/** Как зовут агента. */
export const AGENT_NAME = "Tulpar";

/** qwen/qwen3.8-27b → «Qwen3.8 27B». */
export function modelName(key: string): string {
  return (key.split("/").pop() ?? key)
    .split("-")
    .map((w, i) => (/^a?\d+b$/i.test(w) ? w.toUpperCase() : i ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}
