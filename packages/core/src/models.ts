import {
  type DiscoveredModel,
  type Discovery,
  discoverModels,
  effortsOf,
  loadModel,
  ModelError,
  profileFor,
  type ReasoningEffort,
  unloadModel,
} from "@harness/model";
import { type ModelState, modelName } from "@harness/protocol";

/** Модель, с которой ядро работает прямо сейчас, и всё, что от неё зависит. */
export interface ActiveModel {
  key: string;
  /** Окно контекста; null — сервер не сообщил. */
  window: number | null;
  /** Видит ли картинки; нет — сервер не сообщил, пробуем. */
  vision?: boolean;
  /** Режимы рассуждений, от слабого к сильному. */
  efforts: ReasoningEffort[];
  maxTokens: number;
}

export interface ModelsOptions {
  baseUrl: string;
  apiKey?: string;
  /** Модель задана при запуске (--model): другую не брать, даже если загружена только она. */
  pinned?: string;
  /** Явное окно контекста вместо окна сервера (evals --context). */
  window?: number;
  /** Явный лимит ответа вместо лимита из профиля. */
  maxTokens?: number;
}

/** Работать не с чем: сообщение показывается человеку как есть. */
export class ModelNotLoadedError extends Error {
  override name = "ModelNotLoadedError";
}

/**
 * Модели сервера (D-090). LM Studio на запрос к незагруженной модели молча загружает её рядом с
 * нынешней, и память кончается (BUG-048). Поэтому ядро берёт то, что уже загружено, перед каждым
 * запросом проверяет, что модель на месте, а загружает только по прямой просьбе человека (`use`).
 */
export class Models {
  private readonly o: ModelsOptions;
  private active: ActiveModel | null = null;
  private list: DiscoveredModel[] = [];
  /** Что выбрал человек, если загружено несколько. */
  private chosen: string | undefined;
  private work: Promise<void> | undefined;
  private loading: string | undefined;
  private problem: string | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(o: ModelsOptions) {
    this.o = o;
  }

  /** Последняя известная модель; null — ни одной не загружено. */
  get current(): ActiveModel | null {
    return this.active;
  }

  get switching(): boolean {
    return this.work !== undefined;
  }

  onChange(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** Модель для хода: выбранная человеком, иначе прежняя модель чата, иначе та, что загружена. */
  async resolve(prefer?: string): Promise<ActiveModel> {
    while (this.work) await this.work;
    const before = this.active?.key;
    let d: Discovery;
    try {
      d = await this.discover();
    } catch (e) {
      // это не LM Studio: сам он моделей не загружает, спрашивать не о чем
      const key = this.o.pinned ?? this.active?.key ?? prefer;
      if (key && e instanceof ModelError && e.kind === "http" && e.status !== 401 && e.status !== 403)
        return this.describe(key);
      this.active = null;
      this.problem = (e as Error).message;
      if (before) this.changed();
      throw e;
    }
    this.list = d.models;
    const found = this.pick(d, prefer);
    this.active =
      typeof found === "string" ? this.describe(found) : found ? this.describe(found.key, found) : null;
    this.problem = this.active ? undefined : this.nothing(d);
    if (this.active?.key !== before) this.changed();
    if (!this.active) throw new ModelNotLoadedError(this.problem);
    return this.active;
  }

  /** Перед каждым запросом к модели: под каким id её просить. Не загружена — запроса не будет. */
  readonly guard = async (key: string, signal?: AbortSignal): Promise<string> => {
    let d: Discovery;
    try {
      d = await this.discover(signal);
    } catch (e) {
      if (e instanceof ModelError && e.kind === "http") return key;
      throw e;
    }
    if (d.source !== "lmstudio") return key;
    const ids = this.find(d, key)?.loaded.map((i) => i.id) ?? [];
    if (ids.includes(key)) return key;
    if (ids[0]) return ids[0];
    throw new ModelNotLoadedError(
      `Модель ${modelName(key)} выгрузили из LM Studio. Отправь сообщение ещё раз: я возьму ту, что загружена.`,
    );
  };

  /** Начать работать с моделью. Не загружена — выгрузить нынешнюю и загрузить её: вместе не поместятся. */
  use(key: string): void {
    if (this.o.pinned) throw new Error(`Ядро запущено с --model ${this.o.pinned}: сменить модель нельзя`);
    if (this.work) throw new Error("Модель уже переключается");
    this.problem = undefined;
    this.work = this.switchTo(key)
      .catch((e) => (e as Error).message)
      .then(async (failed) => {
        this.loading = undefined;
        this.work = undefined;
        await this.resolve().catch(() => {});
        if (failed) this.problem = `Не удалось переключиться на ${modelName(key)}. ${failed}`;
        this.changed();
      });
  }

  /** Для окна: что скачано, что загружено, с чем работаем. `effort` — режим, если в чате не выбран. */
  state(effort: ReasoningEffort): ModelState {
    const a = this.active;
    return {
      current: a && { key: a.key, efforts: a.efforts, effort },
      // модели без инструментов (картинки, эмбеддинги) агенту не подходят
      models: this.list
        .filter((m) => m.type === "llm" && (m.capabilities.toolUse || m.key === a?.key))
        .map((m) => ({
          key: m.key,
          loaded: m.loaded.length > 0,
          window: windowOf(m),
          sizeBytes: m.sizeBytes,
        })),
      ...(this.loading ? { loading: this.loading } : {}),
      ...(this.problem ? { problem: this.problem } : {}),
    };
  }

  private async switchTo(key: string): Promise<undefined> {
    const d = await this.discover();
    this.list = d.models;
    const m = this.find(d, key);
    if (!m) throw new Error("Такой модели в LM Studio нет.");
    if (m.loaded.length === 0) {
      this.loading = key;
      this.active = null;
      this.changed();
      const auth = this.o.apiKey ? { apiKey: this.o.apiKey } : {};
      for (const other of d.models)
        if (other.type === "llm") for (const i of other.loaded) await unloadModel(this.o.baseUrl, i.id, auth);
      const contextLength = Math.min(
        profileFor(key).contextTarget,
        m.maxContextLength ?? Number.MAX_SAFE_INTEGER,
      );
      await loadModel(this.o.baseUrl, key, { contextLength, ...auth });
    }
    this.chosen = key;
  }

  private discover(signal?: AbortSignal): Promise<Discovery> {
    return discoverModels(this.o.baseUrl, {
      ...(this.o.apiKey ? { apiKey: this.o.apiKey } : {}),
      ...(signal ? { signal } : {}),
    });
  }

  private find(d: Discovery, key: string): DiscoveredModel | undefined {
    return d.models.find((m) => m.key === key || m.loaded.some((i) => i.id === key));
  }

  private pick(d: Discovery, prefer?: string): DiscoveredModel | string | undefined {
    if (d.source !== "lmstudio") return this.o.pinned ?? this.chosen ?? d.models[0]?.key;
    const loaded = d.models.filter((m) => m.type === "llm" && m.loaded.length > 0);
    const has = (key: string | undefined) =>
      key === undefined ? undefined : loaded.find((m) => m.key === key || m.loaded.some((i) => i.id === key));
    if (this.o.pinned) return has(this.o.pinned);
    return has(this.chosen) ?? has(prefer) ?? loaded.find((m) => m.capabilities.toolUse) ?? loaded[0];
  }

  private describe(key: string, m?: DiscoveredModel): ActiveModel {
    return {
      key,
      window: this.o.window ?? (m ? windowOf(m) : null),
      ...(m ? { vision: m.capabilities.vision } : {}),
      efforts: effortsOf(m?.capabilities.reasoning?.options ?? []),
      maxTokens: this.o.maxTokens ?? profileFor(key).maxOutputTokens,
    };
  }

  private nothing(d: Discovery): string {
    const { pinned } = this.o;
    const loaded = d.models.filter((m) => m.type === "llm" && m.loaded.length > 0).map((m) => m.key);
    if (pinned)
      return `Модель ${pinned} не загружена в LM Studio${loaded.length ? ` (загружена ${loaded.join(", ")})` : ""}. Сам я модели не загружаю: загрузи её там.`;
    return "В LM Studio не загружена ни одна модель. Загрузи её там или выбери внизу слева.";
  }

  private changed(): void {
    for (const l of this.listeners) l();
  }
}

function windowOf(m: DiscoveredModel): number | null {
  return m.loaded.find((i) => i.contextLength)?.contextLength ?? null;
}
