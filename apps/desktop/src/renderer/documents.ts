/**
 * Документы вкладками рядом с чатом (U-04), сторона окна: что открыто, что выбрано, что с файлом
 * случилось. Сами файлы читает главный процесс; окно знает только номер документа.
 */
import type { Workbook } from "@harness/protocol";
import { useSyncExternalStore } from "react";
import type { Box } from "./browser.js";

export interface DocInfo {
  id: string;
  chat: string;
  name: string;
  path: string;
  /** office — Word и PowerPoint, table — Excel и CSV: их сначала переводит демон (U-05). */
  kind: "pdf" | "html" | "image" | "markdown" | "text" | "audio" | "video" | "office" | "table";
  url: string;
  version: string;
  outside: boolean;
}

export interface Doc extends DocInfo {
  /** Файл удалили или перенесли. */
  gone: boolean;
  /** Сайты, к которым страница обращалась при закрытом интернете. */
  asked: string[];
  online: boolean;
  /** Второй вид файла: текст вместо страницы, страницы вместо таблицы Excel. */
  code: boolean;
}

export type DocEvent =
  | { type: "changed"; id: string; version: string }
  | { type: "gone"; id: string }
  | { type: "blocked"; id: string; host: string }
  | { type: "link"; id: string; url: string }
  | { type: "found"; id: string; count: number; now: number }
  | { type: "find"; id: string };

export interface DocText {
  text: string;
  cut: boolean;
}

/** Почему документ Office не показать и чего для этого не хватает. */
export interface DocProblem {
  problem: string;
  need?: "libreoffice" | "docs" | undefined;
}

export interface DocsBridge {
  /** null — этот файл вкладкой не показать: другой тип или чужая папка. */
  open(chat: string, path: string): Promise<DocInfo | null>;
  close(id: string): void;
  place(id: string, box: Box | null): void;
  cover(id: string): Promise<string | null>;
  text(id: string): Promise<DocText | null>;
  /** Приготовить страницы документа Office; null — готовы. */
  prepare(id: string): Promise<DocProblem | null>;
  table(id: string): Promise<Workbook | DocProblem>;
  reload(id: string): void;
  online(id: string, on: boolean): Promise<void>;
  /** Пустой текст — закончить поиск. `next` — следующее совпадение, `back` — в обратную сторону. */
  find(id: string, text: string, how?: { back?: boolean; next?: boolean }): void;
  /** Открыть в программе macOS; ответ — текст ошибки. */
  outside(id: string): Promise<string>;
  reveal(id: string): void;
  onEvent(cb: (e: DocEvent) => void): () => void;
}

export const docsBridge = (): DocsBridge | undefined => globalThis.window?.harness?.docs;

export interface DocsState {
  docs: Doc[];
  /** Выбранная вкладка каждого чата. */
  active: Record<string, string>;
  /** Что смотрели в чате последним: панель закрыли и открыли снова. */
  last: Record<string, string>;
}

export type DocsAction =
  | { type: "opened"; doc: DocInfo }
  | { type: "closed"; id: string }
  | { type: "selected"; chat: string; id: string | null }
  | { type: "online"; id: string; on: boolean }
  | { type: "code"; id: string; on: boolean }
  | DocEvent;

export const NO_DOCS: DocsState = { docs: [], active: {}, last: {} };

export function docsReducer(was: DocsState, a: DocsAction): DocsState {
  const s = step(was, a);
  return s.active === was.active ? s : { ...s, last: { ...s.last, ...s.active } };
}

function step(s: DocsState, a: DocsAction): DocsState {
  const edit = (id: string, patch: Partial<Doc>): DocsState =>
    s.docs.some((d) => d.id === id)
      ? { ...s, docs: s.docs.map((d) => (d.id === id ? { ...d, ...patch } : d)) }
      : s;
  switch (a.type) {
    case "opened": {
      const active = { ...s.active, [a.doc.chat]: a.doc.id };
      const fresh = { gone: false, asked: [], online: false, code: false };
      return s.docs.some((d) => d.id === a.doc.id)
        ? { ...edit(a.doc.id, { version: a.doc.version, gone: false }), active }
        : { ...s, docs: [...s.docs, { ...a.doc, ...fresh }], active };
    }
    case "closed": {
      const doc = s.docs.find((d) => d.id === a.id);
      if (!doc) return s;
      const docs = s.docs.filter((d) => d !== doc);
      if (s.active[doc.chat] !== a.id) return { ...s, docs };
      // на место закрытой встаёт соседняя: та, что справа, а у последней — слева
      const row = s.docs.filter((d) => d.chat === doc.chat);
      const at = row.indexOf(doc);
      const { [doc.chat]: _closed, ...active } = s.active;
      const next = row[at + 1] ?? row[at - 1];
      return { ...s, docs, active: next ? { ...active, [doc.chat]: next.id } : active };
    }
    case "selected": {
      const { [a.chat]: _was, ...active } = s.active;
      return { ...s, active: a.id ? { ...active, [a.chat]: a.id } : active };
    }
    case "online":
      return edit(a.id, { online: a.on, asked: [] });
    case "code":
      return edit(a.id, { code: a.on });
    case "changed":
      return edit(a.id, { version: a.version, gone: false });
    case "gone":
      return edit(a.id, { gone: true });
    case "blocked": {
      const asked = s.docs.find((d) => d.id === a.id)?.asked;
      return !asked || asked.includes(a.host) ? s : edit(a.id, { asked: [...asked, a.host] });
    }
    default:
      return s;
  }
}

let state = NO_DOCS;
let started = false;
const listeners = new Set<() => void>();
const others = new Set<(e: DocEvent) => void>();

export function changeDocs(a: DocsAction): void {
  const next = docsReducer(state, a);
  if (next === state) return;
  state = next;
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  if (!started) {
    started = true;
    docsBridge()?.onEvent((e) => {
      changeDocs(e);
      for (const o of others) o(e);
    });
  }
  return () => listeners.delete(l);
}

export const useDocs = (): DocsState => useSyncExternalStore(subscribe, () => state);

/** Нажатая ссылка, ход поиска и ⌘F внутри документа. */
export function onDocEvent(cb: (e: DocEvent) => void): () => void {
  others.add(cb);
  return () => others.delete(cb);
}

/** Открыть вкладкой; false — вкладкой этот файл не показать. */
export async function openDoc(chat: string, path: string): Promise<boolean> {
  const doc = await docsBridge()?.open(chat, path);
  if (doc) changeDocs({ type: "opened", doc });
  return Boolean(doc);
}

export function closeDoc(id: string): void {
  docsBridge()?.close(id);
  changeDocs({ type: "closed", id });
}

/** Места, где встречается текст, без учёта регистра. */
export function matches(text: string, query: string, limit = 2000): number[] {
  const low = text.toLowerCase();
  // у редких букв строчная длиннее заглавной, и места съехали бы
  const [where, what] = low.length === text.length ? [low, query.toLowerCase()] : [text, query];
  const at: number[] = [];
  if (!what) return at;
  for (let i = where.indexOf(what); i >= 0 && at.length < limit; i = where.indexOf(what, i + what.length))
    at.push(i);
  return at;
}
