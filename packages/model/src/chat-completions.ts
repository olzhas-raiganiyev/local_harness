import { readFileSync } from "node:fs";
import { Agent, fetch as undiciFetch } from "undici";
import { isRetryableStatus, ModelError } from "./errors.js";
import { readSseData } from "./sse.js";
import type {
  CallOptions,
  ChatMessage,
  ChatRequest,
  ChatResult,
  ContentPart,
  ModelClient,
  StreamEvent,
  ToolCall,
  Usage,
} from "./types.js";

export interface ChatCompletionsOptions {
  /** Например http://localhost:1235/v1 — только из конфига (D-012). */
  baseUrl: string;
  /** Токен LM Studio (Bearer). Не хранить в конфиге — Keychain/env. */
  apiKey?: string;
  /**
   * Предел ожидания: и первого байта (долгий prefill), и тишины внутри стрима — сервер молчит, пока
   * модель пишет длинный вызов инструмента (BUG-027). По умолчанию 30 мин.
   */
  timeoutMs?: number;
  /** Повторы при сетевых ошибках, 429 и 5xx (только до начала ответа). По умолчанию 4. */
  maxRetries?: number;
  /** База экспоненциальной задержки между повторами, мс. По умолчанию 500. */
  retryBaseMs?: number;
  fetch?: typeof fetch;
  /**
   * Проверка перед каждой попыткой: возвращает id модели для запроса или бросает ошибку, и тогда
   * запроса не будет. Нужна там, где сервер сам загружает модель по запросу (BUG-048).
   */
  guard?: (model: string, signal?: AbortSignal) => Promise<string>;
}

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

/** fetch без скрытых 300 секунд Node на заголовки и на тишину между кусками ответа (BUG-027). */
function patientFetch(timeoutMs: number): typeof fetch {
  const dispatcher = new Agent({ headersTimeout: timeoutMs, bodyTimeout: timeoutMs });
  return ((url: string, init: object) =>
    undiciFetch(url, { ...init, dispatcher })) as unknown as typeof fetch;
}

function toWireContent(content: string | ContentPart[]): unknown {
  if (typeof content === "string") return content;
  return content.map((p) => {
    if (p.type !== "image_file") return p;
    try {
      const url = `data:image/jpeg;base64,${readFileSync(p.file).toString("base64")}`;
      return { type: "image_url", image_url: { url } };
    } catch {
      // копию удалили: старый тред должен продолжаться
      return { type: "text", text: "[картинка больше недоступна: открой файл заново]" };
    }
  });
}

/** Перевод внутренних сообщений в формат OpenAI Chat Completions. */
export function toWireMessages(messages: ChatMessage[]): Record<string, unknown>[] {
  return messages.map((m) => {
    switch (m.role) {
      case "assistant": {
        const wire: Record<string, unknown> = { role: "assistant", content: m.content };
        if (m.toolCalls?.length) {
          wire.tool_calls = m.toolCalls.map((c) => ({
            id: c.id,
            type: "function",
            function: { name: c.name, arguments: c.arguments },
          }));
        }
        return wire;
      }
      case "tool":
        return { role: "tool", tool_call_id: m.toolCallId, content: toWireContent(m.content) };
      default:
        return { role: m.role, content: toWireContent(m.content) };
    }
  });
}

export function toWireRequest(req: ChatRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    messages: toWireMessages(req.messages),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    body.tool_choice = req.toolChoice ?? "auto";
  }
  if (req.reasoningEffort) body.reasoning_effort = req.reasoningEffort;
  if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens;
  if (req.temperature !== undefined) body.temperature = req.temperature;
  return body;
}

interface WireDelta {
  content?: string | null;
  reasoning_content?: string | null;
  reasoning?: string | null;
  tool_calls?: {
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
  }[];
}

interface WireChunk {
  choices?: { delta?: WireDelta; finish_reason?: string | null }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number } | null;
    completion_tokens_details?: { reasoning_tokens?: number } | null;
  } | null;
  error?: { message?: string } | string;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new ModelError("aborted", "Запрос отменён"));
      },
      { once: true },
    );
  });

export class ChatCompletionsClient implements ModelClient {
  private readonly url: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly guard: ChatCompletionsOptions["guard"];

  constructor(opts: ChatCompletionsOptions) {
    this.url = `${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = opts.maxRetries ?? 4;
    this.retryBaseMs = opts.retryBaseMs ?? 500;
    this.fetchImpl = opts.fetch ?? patientFetch(this.timeoutMs);
    this.guard = opts.guard;
  }

  async chat(req: ChatRequest, opts: CallOptions = {}): Promise<ChatResult> {
    const it = this.stream(req, opts);
    while (true) {
      const r = await it.next();
      if (r.done) return r.value;
    }
  }

  async *stream(req: ChatRequest, opts: CallOptions = {}): AsyncGenerator<StreamEvent, ChatResult> {
    const started = performance.now();
    const res = await this.connect(req, opts);
    if (!res.body) throw new ModelError("protocol", "Пустое тело ответа");

    let content = "";
    let reasoning = "";
    let finishReason: string | null = null;
    let usage: Usage | null = null;
    let ttftMs: number | null = null;
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    const markFirst = () => {
      if (ttftMs === null) ttftMs = performance.now() - started;
    };

    try {
      for await (const data of readSseData(res.body)) {
        if (data === "[DONE]") break;
        let chunk: WireChunk;
        try {
          chunk = JSON.parse(data) as WireChunk;
        } catch {
          throw new ModelError("protocol", `Невалидный JSON в стриме: ${data.slice(0, 200)}`);
        }
        if (chunk.error) {
          const msg = typeof chunk.error === "string" ? chunk.error : (chunk.error.message ?? "ошибка");
          throw new ModelError("http", `Ошибка сервера в стриме: ${msg}`);
        }
        if (chunk.usage) {
          const cached = chunk.usage.prompt_tokens_details?.cached_tokens;
          const thought = chunk.usage.completion_tokens_details?.reasoning_tokens;
          usage = {
            promptTokens: chunk.usage.prompt_tokens ?? 0,
            completionTokens: chunk.usage.completion_tokens ?? 0,
            ...(cached !== undefined ? { cachedTokens: cached } : {}),
            ...(thought ? { reasoningTokens: thought } : {}),
          };
        }
        for (const choice of chunk.choices ?? []) {
          const d = choice.delta ?? {};
          const r = d.reasoning_content ?? d.reasoning;
          if (r) {
            markFirst();
            reasoning += r;
            yield { type: "reasoning", delta: r };
          }
          if (d.content) {
            markFirst();
            content += d.content;
            yield { type: "text", delta: d.content };
          }
          for (const [pos, tc] of (d.tool_calls ?? []).entries()) {
            markFirst();
            const index = tc.index ?? pos;
            const cur = calls.get(index) ?? { id: "", name: "", arguments: "" };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name += tc.function.name;
            const argsDelta = tc.function?.arguments ?? "";
            cur.arguments += argsDelta;
            calls.set(index, cur);
            const ev: Extract<StreamEvent, { type: "tool_call" }> = {
              type: "tool_call",
              index,
              argumentsDelta: argsDelta,
            };
            if (tc.function?.name) ev.name = tc.function.name;
            yield ev;
          }
          if (choice.finish_reason) finishReason = choice.finish_reason;
        }
      }
    } catch (e) {
      if (e instanceof ModelError) throw e;
      if (opts.signal?.aborted) throw new ModelError("aborted", "Запрос отменён");
      throw new ModelError("stream_interrupted", `Стрим оборвался: ${reason(e)}`, {
        retryable: true,
      });
    }

    const toolCalls: ToolCall[] = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([i, c]) => ({ id: c.id || `call_${i}`, name: c.name, arguments: c.arguments }));
    const result: ChatResult = {
      content,
      reasoning,
      toolCalls,
      finishReason,
      usage,
      timings: { ttftMs, totalMs: performance.now() - started },
    };
    yield { type: "done", result };
    return result;
  }

  /** Соединение с повторами: только до получения успешных заголовков ответа. */
  private async connect(req: ChatRequest, { signal, onRetry }: CallOptions): Promise<Response> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    let lastError: ModelError | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) {
        if (lastError) onRetry?.(lastError, attempt);
        const delay = Math.min(this.retryBaseMs * 2 ** (attempt - 1), 8000) * (0.5 + Math.random() / 2);
        await sleep(delay, signal);
      }
      let model = req.model;
      try {
        // перед каждой попыткой: пока ждали повтора, модель могли выгрузить
        if (this.guard) model = await this.guard(req.model, signal);
      } catch (e) {
        if (signal?.aborted) throw new ModelError("aborted", "Запрос отменён");
        if (!(e instanceof ModelError && e.retryable)) throw e;
        lastError = e;
        continue;
      }
      const body = JSON.stringify(toWireRequest({ ...req, model }));
      const timeout = AbortSignal.timeout(this.timeoutMs);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      try {
        const res = await this.fetchImpl(this.url, { method: "POST", headers, body, signal: combined });
        if (res.ok) return res;
        const text = await res.text().catch(() => "");
        lastError = new ModelError("http", `HTTP ${res.status}: ${extractMessage(text)}`, {
          status: res.status,
          retryable: isRetryableStatus(res.status),
        });
      } catch (e) {
        if (signal?.aborted) throw new ModelError("aborted", "Запрос отменён");
        lastError = timeout.aborted
          ? new ModelError("timeout", `Нет ответа за ${this.timeoutMs} мс`, { retryable: true })
          : new ModelError("network", `Сервер недоступен: ${(e as Error).message}`, { retryable: true });
      }
      if (!lastError.retryable) throw lastError;
    }
    throw lastError ?? new ModelError("network", "Неизвестная ошибка соединения");
  }
}

/** undici пишет в message только «terminated», настоящая причина — в cause. */
function reason(e: unknown): string {
  const { message, cause } = e as Error;
  return cause instanceof Error ? `${message} (${cause.message})` : message;
}

function extractMessage(text: string): string {
  try {
    const j = JSON.parse(text) as { error?: { message?: string } | string };
    if (typeof j.error === "string") return j.error;
    if (j.error?.message) return j.error.message;
  } catch {}
  return text.slice(0, 300) || "(пустой ответ)";
}
