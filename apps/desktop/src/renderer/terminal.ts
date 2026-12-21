/**
 * Встроенный терминал (P2-10), сторона рендерера: какой shell принадлежит какому треду.
 * Сам shell живёт в main-процессе Electron (node-pty), сюда приходят только id сессии и байты.
 * Состояние вне React: терминал треда переживает переключение тредов и закрытие панели.
 */

export type TerminalEvent =
  { type: "data"; id: string; data: string } | { type: "exit"; id: string; code: number; signal?: number };

export interface TermBridge {
  open(req: { cwd: string; cols: number; rows: number }): Promise<{ id: string; shell: string; cwd: string }>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  close(id: string): void;
  onEvent(cb: (ev: TerminalEvent) => void): () => void;
}

/** То, что умеет экран (xterm.Terminal) — для тестов хватает подделки. */
export interface TermScreen {
  write(data: string): void;
}

export type TermStatus = "starting" | "running" | "exited" | "error";

export interface TermState {
  status: TermStatus;
  cwd: string;
  shell?: string;
  code?: number;
  error?: string;
}

interface Entry {
  state: TermState;
  screen: TermScreen;
  sessionId?: string | undefined;
  /** Номер попытки: ответ open от прежней попытки (перезапуск, закрытие) игнорируется. */
  attempt: number;
}

export function exitLine(code: number, signal?: number): string {
  const why = signal ? `сигнал ${signal}` : `код ${code}`;
  return `\r\n\x1b[2m[процесс завершён, ${why} — «↻ Перезапустить» откроет новый]\x1b[0m\r\n`;
}

export class TerminalManager {
  private readonly entries = new Map<string, Entry>();
  private readonly threadOf = new Map<string, string>();
  /** События сессии, пришедшие раньше ответа open (приглашение shell может обогнать IPC). */
  private readonly early = new Map<string, TerminalEvent[]>();
  /** Сессии, закрытые нами: их запоздалые события (exit после kill) просто отбрасываются. */
  private readonly dead = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private readonly bridge: TermBridge;

  constructor(bridge: TermBridge) {
    this.bridge = bridge;
    bridge.onEvent((ev) => this.onEvent(ev));
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;

  state(threadId: string): TermState | undefined {
    return this.entries.get(threadId)?.state;
  }

  /** Открыть shell треда, если его ещё нет или прежний завершился. */
  async start(threadId: string, cwd: string, cols: number, rows: number, screen: TermScreen): Promise<void> {
    const prev = this.entries.get(threadId);
    if (prev && (prev.state.status === "starting" || prev.state.status === "running")) {
      prev.screen = screen;
      return;
    }
    const attempt = (prev?.attempt ?? 0) + 1;
    const entry: Entry = { state: { status: "starting", cwd }, screen, attempt };
    this.entries.set(threadId, entry);
    this.changed();
    try {
      const r = await this.bridge.open({ cwd, cols, rows });
      if (this.entries.get(threadId) !== entry || entry.attempt !== attempt) {
        // пока открывали, сессию закрыли или перезапустили — этот shell никому не нужен
        this.dead.add(r.id);
        this.bridge.close(r.id);
        this.early.delete(r.id);
        return;
      }
      entry.sessionId = r.id;
      entry.state = { status: "running", cwd: r.cwd, shell: r.shell };
      this.threadOf.set(r.id, threadId);
      this.changed();
      for (const ev of this.early.get(r.id) ?? []) this.onEvent(ev);
      this.early.delete(r.id);
    } catch (e) {
      if (this.entries.get(threadId) !== entry) return;
      const error =
        e instanceof Error
          ? e.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, "")
          : String(e);
      entry.state = { status: "error", cwd, error };
      screen.write(`\x1b[31m${error}\x1b[0m\r\n`);
      this.changed();
    }
  }

  /** Перезапуск: прежний shell закрывается, новый — в той же папке. */
  async restart(threadId: string, cwd: string, cols: number, rows: number): Promise<void> {
    const e = this.entries.get(threadId);
    if (!e) return;
    this.kill(e);
    e.state = { ...e.state, status: "exited" };
    e.screen.write("\r\n");
    await this.start(threadId, cwd, cols, rows, e.screen);
  }

  input(threadId: string, data: string): void {
    const e = this.entries.get(threadId);
    if (e?.sessionId && e.state.status === "running") this.bridge.write(e.sessionId, data);
  }

  resize(threadId: string, cols: number, rows: number): void {
    const e = this.entries.get(threadId);
    if (e?.sessionId && e.state.status === "running" && cols > 0 && rows > 0)
      this.bridge.resize(e.sessionId, cols, rows);
  }

  /** Закрыть терминал треда совсем: shell завершается, экран забывается. */
  close(threadId: string): void {
    const e = this.entries.get(threadId);
    if (!e) return;
    this.kill(e);
    this.entries.delete(threadId);
    this.changed();
  }

  private kill(e: Entry): void {
    e.attempt += 1;
    if (e.sessionId) {
      this.threadOf.delete(e.sessionId);
      this.dead.add(e.sessionId);
      if (e.state.status === "running") this.bridge.close(e.sessionId);
      e.sessionId = undefined;
    }
  }

  private onEvent(ev: TerminalEvent): void {
    if (this.dead.has(ev.id)) {
      if (ev.type === "exit") this.dead.delete(ev.id);
      return;
    }
    const threadId = this.threadOf.get(ev.id);
    const e = threadId ? this.entries.get(threadId) : undefined;
    if (!e || e.sessionId !== ev.id) {
      this.early.set(ev.id, [...(this.early.get(ev.id) ?? []), ev].slice(-256));
      return;
    }
    if (ev.type === "data") {
      e.screen.write(ev.data);
      return;
    }
    this.threadOf.delete(ev.id);
    e.sessionId = undefined;
    e.state = { ...e.state, status: "exited", code: ev.code };
    e.screen.write(exitLine(ev.code, ev.signal));
    this.changed();
  }

  private changed(): void {
    this.version += 1;
    for (const fn of this.listeners) fn();
  }
}
