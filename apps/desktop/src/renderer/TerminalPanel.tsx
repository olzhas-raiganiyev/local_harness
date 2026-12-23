import type { Thread } from "@harness/protocol";
import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { type PointerEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "./icons.js";
import { TerminalManager, type TermState } from "./terminal.js";

/**
 * Панель терминала (P2-10): xterm.js внизу окна, shell — в папке треда (в worktree — внутри него).
 * Экран и shell каждого треда живут вне React: переключение тредов и «Скрыть» их не убивают.
 */

interface Screen {
  term: Terminal;
  fit: FitAddon;
  host: HTMLDivElement;
}

let manager: TerminalManager | null = null;
const screens = new Map<string, Screen>();

function getManager(): TerminalManager | null {
  if (!manager && window.harness?.terminal) manager = new TerminalManager(window.harness.terminal);
  return manager;
}

const noSubscribe = () => () => {};
const zero = () => 0;
const FONT = '"JetBrains Mono Variable", ui-monospace, "SF Mono", Menlo, monospace';
const HEIGHT_KEY = "harness.terminal.height";

/** xterm не понимает var() и light-dark(): цвета берём уже посчитанными. */
function theme(): ITheme {
  const probe = document.createElement("span");
  document.body.append(probe);
  const v = (name: string) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };
  const colors = {
    background: v("--side"),
    foreground: v("--ink"),
    cursor: v("--ink"),
    cursorAccent: v("--side"),
    selectionBackground: v("--select"),
  };
  probe.remove();
  return colors;
}

// сменилась тема системы или окна — перекрасить все открытые экраны
if (typeof window !== "undefined" && window.matchMedia) {
  const repaint = () => {
    for (const s of screens.values()) s.term.options.theme = theme();
  };
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", repaint);
  window.addEventListener("harness:theme", repaint);
}

function fit(s: Screen): void {
  // скрытый или нулевой контейнер: fit посчитал бы 0 колонок
  if (s.host.clientWidth > 0 && s.host.clientHeight > 0) s.fit.fit();
}

function screenFor(threadId: string, m: TerminalManager): Screen {
  const old = screens.get(threadId);
  if (old) return old;
  const term = new Terminal({
    fontFamily: FONT,
    fontSize: 12.5,
    cursorBlink: true,
    scrollback: 5000,
    macOptionIsMeta: true,
    theme: theme(),
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  const host = document.createElement("div");
  host.className = "term-host";
  term.onData((d) => m.input(threadId, d));
  term.onResize(({ cols, rows }) => m.resize(threadId, cols, rows));
  const s = { term, fit: fitAddon, host };
  screens.set(threadId, s);
  return s;
}

/** Завершить shell треда и забыть его экран. */
function dispose(threadId: string): void {
  getManager()?.close(threadId);
  const s = screens.get(threadId);
  s?.term.dispose();
  s?.host.remove();
  screens.delete(threadId);
}

function statusText(st: TermState | undefined): string {
  if (!st) return "";
  if (st.status === "starting") return "запуск…";
  if (st.status === "running") return "";
  if (st.status === "exited") return `завершён (код ${st.code ?? "?"})`;
  return "ошибка";
}

function baseName(p: string | undefined): string {
  return p ? (p.split("/").at(-1) ?? p) : "";
}

export function TerminalPanel({ thread, onHide }: { thread: Thread; onHide: () => void }) {
  const m = getManager();
  const box = useRef<HTMLDivElement>(null);
  useSyncExternalStore(m?.subscribe ?? noSubscribe, m?.getVersion ?? zero);
  const st = m?.state(thread.id);
  const [height, setHeight] = useState(() => Number(localStorage.getItem(HEIGHT_KEY)) || 260);

  useEffect(() => {
    const el = box.current;
    if (!m || !el) return;
    const s = screenFor(thread.id, m);
    el.appendChild(s.host);
    if (!s.term.element) s.term.open(s.host);
    fit(s);
    void m.start(thread.id, thread.cwd, s.term.cols, s.term.rows, s.term);
    s.term.focus();
    const ro = new ResizeObserver(() => fit(s));
    ro.observe(el);
    return () => {
      ro.disconnect();
      s.host.remove();
    };
  }, [m, thread.id, thread.cwd]);

  const restart = () => {
    const s = screens.get(thread.id);
    if (!m || !s) return;
    void m.restart(thread.id, thread.cwd, s.term.cols, s.term.rows);
    s.term.focus();
  };

  const startDrag = (e: PointerEvent<HTMLDivElement>) => {
    const startY = e.clientY;
    const startH = height;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    let last = startH;
    const move = (ev: globalThis.PointerEvent) => {
      last = Math.round(Math.min(window.innerHeight * 0.75, Math.max(120, startH + startY - ev.clientY)));
      setHeight(last);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      localStorage.setItem(HEIGHT_KEY, String(last));
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  const status = statusText(st);
  return (
    <section className="terminal" style={{ height }} aria-label="Терминал">
      <div className="terminal-grip" onPointerDown={startDrag} title="Потяни, чтобы изменить высоту" />
      <div className="terminal-head">
        <Icon name="term" size={15} />
        <strong>Терминал</strong>
        {st?.shell ? <span className="muted">{baseName(st.shell)}</span> : null}
        <span className="muted terminal-cwd" title={st?.cwd ?? thread.cwd}>
          {st?.cwd ?? thread.cwd}
        </span>
        {status ? <span className={`terminal-status terminal-${st?.status}`}>{status}</span> : null}
        <span className="spacer" />
        {m && st && st.status !== "running" && st.status !== "starting" ? (
          <button type="button" className="text-btn" onClick={restart}>
            Перезапустить
          </button>
        ) : null}
        {m ? (
          <button
            type="button"
            className="text-btn"
            title="Завершить shell этого треда"
            onClick={() => {
              dispose(thread.id);
              onHide();
            }}
          >
            Завершить
          </button>
        ) : null}
        <button
          type="button"
          className="text-btn"
          title="Скрыть панель (shell продолжит работать) — Ctrl+`"
          onClick={onHide}
        >
          Скрыть
        </button>
      </div>
      {m ? (
        <div className="terminal-box" ref={box} />
      ) : (
        <div className="terminal-box terminal-off">
          Терминал работает только в приложении: из браузера нет доступа к shell.
        </div>
      )}
    </section>
  );
}
