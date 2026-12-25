import type { Browser } from "./browser.js";
import { BrowserError, localPart } from "./errors.js";

/**
 * Поисковик (P5-03, D-079, D-083): всё, что известно о нём, — в этом файле. Другой поисковик —
 * другой адрес и другая `readResults`.
 *
 * DuckDuckGo, версия без скриптов: ключ не нужен, robots.txt этого адреса роботов не запрещает.
 * Проверку «вы не робот» не обходим: говорим о ней модели и человеку.
 */
export const SEARCH_URL = "https://html.duckduckgo.com/html/";

export interface SearchHit {
  title: string;
  url: string;
  /** Выдержка со страницы. */
  text: string;
}

export interface SearchPage {
  hits: SearchHit[];
  /** Поисковик просит доказать, что ты не робот. */
  robot: boolean;
  /** Поисковик сам сказал, что ничего не нашлось. */
  empty: boolean;
}

const MAX_HITS = 8;

/** Уходит в страницу целиком, поэтому не ссылается ни на что снаружи. */
export function readResults(): SearchPage {
  const text = (e: Element | null) => (e?.textContent ?? "").replace(/\s+/g, " ").trim();
  const hits: SearchHit[] = [];
  for (const r of document.querySelectorAll(".result:not(.result--ad)")) {
    const a = r.querySelector<HTMLAnchorElement>("a.result__a");
    const to = a && URL.parse(a.href);
    if (!to) continue;
    // ссылка ведёт через перенаправление поисковика: настоящий адрес — в параметре
    const url = to.searchParams.get("uddg") ?? to.href;
    if (/^https?:/.test(url))
      hits.push({ title: text(a), url, text: text(r.querySelector(".result__snippet")) });
  }
  return {
    hits,
    robot: Boolean(document.querySelector('.anomaly-modal__title,#challenge-form,form[action*="anomaly"]')),
    empty: Boolean(document.querySelector(".no-results")),
  };
}

export async function search(
  browser: Browser,
  owner: string,
  query: string,
  o: { url?: string; signal?: AbortSignal | undefined } = {},
): Promise<SearchHit[]> {
  const at = new URL(o.url ?? SEARCH_URL);
  at.searchParams.set("q", query);
  const page = await browser.visit(
    owner,
    async (tab) => {
      await tab.goto(at.href, o.signal);
      return await tab.evaluate(readResults, o.signal);
    },
    o.signal,
    // свой поисковик на этом Mac: его адрес указал в настройках сам человек
    localPart(at.href),
  );
  if (page.robot)
    throw new BrowserError(
      "Поисковик просит доказать, что запрос отправил человек. Обойти это нельзя: открой известный тебе сайт через web_fetch или скажи пользователю, что поиск сейчас недоступен",
    );
  if (!page.hits.length && !page.empty)
    throw new BrowserError("Поисковик ответил непонятной страницей: возможно, он сейчас недоступен");
  const seen = new Set<string>();
  return page.hits.filter((h) => !seen.has(h.url) && Boolean(seen.add(h.url))).slice(0, MAX_HITS);
}
