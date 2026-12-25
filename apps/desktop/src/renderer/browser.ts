/**
 * Панель «Браузер» (P5-06), сторона рендерера: какие страницы открыты и кто ими управляет. Сами страницы
 * живут в главном процессе; в окне — только место под них, поэтому слоёв это не нарушает.
 */
import { useSyncExternalStore } from "react";
import { plainAddress } from "./steps.js";

export interface PageInfo {
  chat: string;
  url: string;
  title: string;
  loading: boolean;
  /** Управляет человек, а не агент. */
  human: boolean;
  back: boolean;
}

export interface PanelState {
  pages: PageInfo[];
  /** Адрес последней закрытой страницы каждого чата. */
  last: Record<string, string>;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PanelEvent =
  | ({ type: "state" } & PanelState)
  /** Человек нажал на страницу, которой управляет агент. */
  | { type: "nudge"; chat: string }
  | { type: "note"; chat: string; text: string };

export interface BrowserBridge {
  state(): Promise<PanelState>;
  /** Где в окне место под страницу чата; null — панель закрыта. */
  place(chat: string, box: Box | null): void;
  /** Убрать страницу под меню; ответ — её снимок. */
  cover(chat: string): Promise<string | null>;
  control(chat: string, human: boolean): void;
  go(chat: string, where: "back" | "reload"): void;
  clear(): Promise<void>;
  onEvent(cb: (e: PanelEvent) => void): () => void;
}

export const browserBridge = (): BrowserBridge | undefined => globalThis.window?.harness?.browser;

let state: PanelState = { pages: [], last: {} };
let started = false;
const listeners = new Set<() => void>();
const others = new Set<(e: PanelEvent) => void>();

function subscribe(l: () => void): () => void {
  listeners.add(l);
  const bridge = browserBridge();
  if (bridge && !started) {
    started = true;
    const set = ({ pages, last }: PanelState) => {
      state = { pages, last };
      for (const x of listeners) x();
    };
    bridge.onEvent((e) => {
      if (e.type === "state") set(e);
      else for (const o of others) o(e);
    });
    void bridge.state().then(set, () => {});
  }
  return () => listeners.delete(l);
}

export const usePanel = (): PanelState => useSyncExternalStore(subscribe, () => state);

/** Остальные события: нажатие на чужую страницу и заметки. */
export function onPanelEvent(cb: (e: PanelEvent) => void): () => void {
  others.add(cb);
  return () => others.delete(cb);
}

/** Адрес для чтения: узел отдельно — по нему видно, чей это сайт. */
export function splitAddress(url: string): { host: string; rest: string } {
  const u = URL.parse(url);
  if (!u) return { host: "", rest: url };
  const rest = plainAddress(u.pathname + u.search);
  return { host: u.host, rest: rest === "/" ? "" : rest };
}

export const overlap = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
