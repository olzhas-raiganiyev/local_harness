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
  /** Умеет ли это окно нажимать, вводить и скачивать (P5-05). Без этого у агента нет `browser`. */
  readonly acts?: boolean;
  /**
   * `local` — локальные узлы, открытые этой вкладке; все остальные ей закрыты (P5-04). `chat` — чей это
   * чат: человек видит страницу в нём (P5-06).
   */
  open(tab: string, signal?: AbortSignal, local?: string[], chat?: string): Promise<void>;
  close(tab: string): Promise<void>;
  send(
    tab: string,
    method: BrowserCommand,
    params?: Record<string, unknown>,
    o?: SendOptions,
  ): Promise<unknown>;
  onEvent(listener: (e: BrowserEvent) => void): () => void;
  /** Скачать адрес в файл `file` (P5-05); без этого скачивания у агента нет. */
  download?(
    tab: string,
    url: string,
    file: string,
    o: { maxBytes: number; signal?: AbortSignal | undefined },
  ): Promise<Downloaded>;
}

export interface Downloaded {
  /** Имя и тип, которые назвал сайт. */
  name: string;
  type: string;
  bytes: number;
}
