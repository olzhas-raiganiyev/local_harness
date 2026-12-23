/** Тема окна: как в системе, светлая или тёмная. Цвета — light-dark() в styles.css. */
export type Theme = "system" | "light" | "dark";
const KEY = "harness.theme";

export function savedTheme(): Theme {
  const t = localStorage.getItem(KEY);
  return t === "light" || t === "dark" ? t : "system";
}

export function applyTheme(t: Theme): void {
  localStorage.setItem(KEY, t);
  document.documentElement.dataset.theme = t;
  window.dispatchEvent(new Event("harness:theme"));
}
