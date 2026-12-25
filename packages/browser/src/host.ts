import type { BrowserCommand, BrowserEvent } from "@harness/protocol";

export interface SendOptions {
  /** Сессия фрейма с другого сайта. */
  session?: string;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
}

/**
 * Где живут страницы. В приложении — окно Electron на другом конце канала, в тестах — подделка.
 * Без окна (`ready === false`) веб-инструментов у агента нет.
 */
export interface BrowserHost {
  readonly ready: boolean;
  /** `local` — локальные узлы, открытые этой вкладке; все остальные ей закрыты (P5-04). */
  open(tab: string, signal?: AbortSignal, local?: string[]): Promise<void>;
  close(tab: string): Promise<void>;
  send(
    tab: string,
    method: BrowserCommand,
    params?: Record<string, unknown>,
    o?: SendOptions,
  ): Promise<unknown>;
  onEvent(listener: (e: BrowserEvent) => void): () => void;
}
