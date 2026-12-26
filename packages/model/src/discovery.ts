import { ModelError } from "./errors.js";

export interface LoadedInstance {
  id: string;
  contextLength: number | null;
  parallel: number | null;
}

export interface DiscoveredModel {
  key: string;
  displayName: string;
  type: string;
  format: string | null;
  quantization: string | null;
  sizeBytes: number | null;
  maxContextLength: number | null;
  loaded: LoadedInstance[];
  capabilities: {
    vision: boolean;
    toolUse: boolean;
    reasoning: { options: string[]; default: string | null } | null;
  };
}

export interface Discovery {
  /** lmstudio — богатые данные REST API; openai — только id из /v1/models. */
  source: "lmstudio" | "openai";
  models: DiscoveredModel[];
}

interface LmStudioModel {
  type?: string;
  key?: string;
  display_name?: string;
  format?: string;
  quantization?: { name?: string };
  size_bytes?: number;
  max_context_length?: number;
  loaded_instances?: { id?: string; config?: { context_length?: number; parallel?: number } }[];
  capabilities?: {
    vision?: boolean;
    trained_for_tool_use?: boolean;
    reasoning?: { allowed_options?: string[]; default?: string };
  };
}

/** http://host:port/v1 → http://host:port */
export function serverOrigin(baseUrl: string): string {
  const u = new URL(baseUrl);
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/v1\/?$/, "").replace(/\/+$/, "")}`;
}

/**
 * Что загружено и что умеет: GET /api/v1/models у LM Studio (context_length, tool use, vision, reasoning).
 * Если это не LM Studio — fallback на OpenAI /v1/models (только id).
 * Важно: окно контекста задаёт сервер при загрузке, клиент его не расширит.
 */
export async function discoverModels(
  baseUrl: string,
  opts: { apiKey?: string; signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<Discovery> {
  const f = opts.fetch ?? fetch;
  const headers: Record<string, string> = {};
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
  const init: RequestInit = { headers };
  if (opts.signal) init.signal = opts.signal;

  const get = async (url: string) => {
    try {
      return await f(url, init);
    } catch (e) {
      throw new ModelError("network", `Сервер недоступен (${url}): ${(e as Error).message}`, {
        retryable: true,
      });
    }
  };

  const rich = await get(`${serverOrigin(baseUrl)}/api/v1/models`);
  if (rich.status === 401 || rich.status === 403) {
    throw new ModelError("http", `Нужна авторизация (HTTP ${rich.status}): задайте токен LM Studio`, {
      status: rich.status,
    });
  }
  if (rich.ok) {
    const json = (await rich.json()) as { models?: LmStudioModel[] };
    return { source: "lmstudio", models: (json.models ?? []).map(fromLmStudio) };
  }

  const basic = await get(`${baseUrl.replace(/\/+$/, "")}/models`);
  if (!basic.ok) throw new ModelError("http", `GET /models → HTTP ${basic.status}`, { status: basic.status });
  const json = (await basic.json()) as { data?: { id: string }[] };
  return {
    source: "openai",
    models: (json.data ?? []).map((m) => ({
      key: m.id,
      displayName: m.id,
      type: "llm",
      format: null,
      quantization: null,
      sizeBytes: null,
      maxContextLength: null,
      loaded: [],
      capabilities: { vision: false, toolUse: false, reasoning: null },
    })),
  };
}

function fromLmStudio(m: LmStudioModel): DiscoveredModel {
  const r = m.capabilities?.reasoning;
  return {
    key: m.key ?? "",
    displayName: m.display_name ?? m.key ?? "",
    type: m.type ?? "llm",
    format: m.format ?? null,
    quantization: m.quantization?.name ?? null,
    sizeBytes: m.size_bytes ?? null,
    maxContextLength: m.max_context_length ?? null,
    loaded: (m.loaded_instances ?? []).map((i) => ({
      id: i.id ?? m.key ?? "",
      contextLength: i.config?.context_length ?? null,
      parallel: i.config?.parallel ?? null,
    })),
    capabilities: {
      vision: m.capabilities?.vision ?? false,
      toolUse: m.capabilities?.trained_for_tool_use ?? false,
      reasoning: r ? { options: r.allowed_options ?? [], default: r.default ?? null } : null,
    },
  };
}

/** Первая загруженная LLM (то, с чем реально можно работать прямо сейчас). */
export function pickLoadedLlm(d: Discovery): DiscoveredModel | undefined {
  return d.models.find((m) => m.type === "llm" && m.loaded.length > 0);
}

async function post(
  baseUrl: string,
  path: string,
  body: unknown,
  opts: { apiKey?: string; fetch?: typeof fetch },
): Promise<void> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
  const url = `${serverOrigin(baseUrl)}${path}`;
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(url, { method: "POST", headers, body: JSON.stringify(body) });
  } catch (e) {
    throw new ModelError("network", `Сервер недоступен (${url}): ${(e as Error).message}`);
  }
  const text = await res.text().catch(() => "");
  if (!res.ok) throw new ModelError("http", `HTTP ${res.status}: ${errorText(text)}`, { status: res.status });
}

function errorText(text: string): string {
  try {
    const { error } = JSON.parse(text) as { error?: { message?: string } | string };
    const message = typeof error === "string" ? error : error?.message;
    if (message) return message;
  } catch {}
  return text.slice(0, 300) || "(пустой ответ)";
}

/** Загрузить модель: POST /api/v1/models/load у LM Studio. Ответ приходит, когда она уже в памяти. */
export function loadModel(
  baseUrl: string,
  model: string,
  opts: { contextLength?: number; apiKey?: string; fetch?: typeof fetch } = {},
): Promise<void> {
  const size = opts.contextLength ? { context_length: opts.contextLength } : {};
  return post(baseUrl, "/api/v1/models/load", { model, ...size }, opts);
}

/** Выгрузить экземпляр модели по его id. */
export function unloadModel(
  baseUrl: string,
  instanceId: string,
  opts: { apiKey?: string; fetch?: typeof fetch } = {},
): Promise<void> {
  return post(baseUrl, "/api/v1/models/unload", { instance_id: instanceId }, opts);
}
