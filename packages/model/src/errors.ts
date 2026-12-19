export type ModelErrorKind =
  | "http" // сервер ответил ошибкой
  | "network" // не удалось соединиться
  | "timeout" // не дождались ответа
  | "aborted" // отменено вызывающим
  | "stream_interrupted" // стрим оборвался после начала ответа
  | "protocol"; // сервер прислал то, что мы не поняли

export class ModelError extends Error {
  readonly kind: ModelErrorKind;
  readonly status: number | undefined;
  readonly retryable: boolean;

  constructor(kind: ModelErrorKind, message: string, opts: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = "ModelError";
    this.kind = kind;
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
  }
}

/** Повторять имеет смысл сеть, таймаут, 429 и 5xx. 4xx — ошибка запроса, повтор не поможет. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}
