import type { BrowserHost, FrameRead, Target } from "@harness/browser";
import type { BrowserEvent } from "@harness/protocol";

export interface FakeElement extends Partial<Target> {
  name: string;
  /** Что происходит по нажатию или Enter; `submit` — разрешил ли человек отправку. */
  press?: (site: FakeSite, submit: boolean) => void;
  value?: string;
}

type Listener = (e: BrowserEvent) => void;

/**
 * Сайт без Electron, на котором можно действовать: элементы — это `FakeElement`, номера идут подряд.
 * Отвечает на функции из `act-page.ts` по их именам.
 */
export class FakeSite implements BrowserHost {
  readonly ready = true;
  readonly acts = true;
  /** Что в итоге сделано: нажатия, ввод, скачивания. */
  readonly log: string[] = [];
  text = ["Заголовок"];
  url = "";
  file = "содержимое";
  private readonly pages: Record<string, FakeElement[]>;
  private readonly listeners = new Set<Listener>();
  private readonly docs = new Map<string, number>();
  private tab = "";
  private loader = 0;
  private submit = false;
  private at = 0;

  constructor(pages: Record<string, FakeElement[]>) {
    this.pages = pages;
  }

  get elements(): FakeElement[] {
    return this.pages[this.url] ?? [];
  }

  async open(tab: string) {
    this.tab = tab;
  }
  async close() {}
  onEvent(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  async download(_tab: string, url: string, file: string) {
    this.log.push(`скачано ${url}`);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(file, this.file);
    return { name: "сайт.pdf", type: "application/pdf", bytes: this.file.length };
  }

  emit(name: BrowserEvent["name"], params: Record<string, unknown>) {
    for (const l of [...this.listeners]) l({ tab: this.tab, name, params });
  }

  /** Перейти на другую страницу. */
  go(url: string) {
    this.url = url;
    const loaderId = `L${++this.loader}`;
    this.docs.set(url, this.loader);
    this.emit("Page.frameNavigated", { frame: { id: "F", loaderId, url } });
    for (const name of ["DOMContentLoaded", "load", "networkAlmostIdle"])
      this.emit("Page.lifecycleEvent", { frameId: "F", loaderId, name });
  }

  /** Страница спрашивает «точно?»; ответ — разрешил ли человек. */
  confirm(message: string) {
    this.emit("Page.javascriptDialogOpening", { type: "confirm", message });
  }

  async send(_tab: string, method: string, p: Record<string, unknown> = {}): Promise<unknown> {
    if (method === "Host.allowSubmit") this.submit = p.allow === true;
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Page.navigate") {
      this.go(String(p.url));
      return { frameId: "F", loaderId: `L${this.loader}` };
    }
    if (method === "Input.insertText") {
      const e = this.elements[this.at];
      if (e) e.value = String(p.text);
      this.log.push(`введено «${p.text}» в ${e?.name}`);
    }
    if (method === "Input.dispatchMouseEvent" && p.type === "mouseReleased") this.press("нажато");
    if (method === "Input.dispatchKeyEvent" && p.type === "keyDown") this.press("Enter в");
    if (method === "Page.captureScreenshot") return { data: Buffer.from("jpeg").toString("base64") };
    if (method === "Runtime.evaluate") return { result: { value: this.evaluate(String(p.expression)) } };
    return {};
  }

  private press(how: string) {
    const e = this.elements[this.at];
    this.log.push(`${how} ${e?.name}`);
    e?.press?.(this, this.submit);
  }

  private evaluate(code: string): unknown {
    const name = /^\((?:async )?function (\w+)/.exec(code)?.[1] ?? "";
    const args = JSON.parse(`[${code.slice(code.lastIndexOf(")(") + 2, -1)}]`) as unknown[];
    const e = this.elements[Number(args[0]) - 1];
    if (name === "readPage") {
      const lines = [
        ...this.text,
        ...this.elements.map((x, i) => `${x.kind ?? "button"} "${x.name}" #${i + 1} = "${x.value ?? ""}"`),
      ];
      const next = Number(args[0]) + this.elements.length;
      const read: FrameRead = {
        url: this.url,
        title: "Страница",
        lines,
        next,
        refs: this.elements.map((_, i) => i + 1),
        busy: false,
        hidden: 0,
        cut: false,
      };
      return read;
    }
    if (name === "inspectElement") {
      const { press: _p, value: _v, ...rest } = e ?? { name: "" };
      return {
        was: e?.name,
        kind: "button",
        type: "",
        disabled: false,
        secret: false,
        search: false,
        url: this.url,
        ...(e ? {} : { gone: true }),
        ...rest,
      } as Target;
    }
    if (name === "findSpot") {
      this.at = Number(args[0]) - 1;
      return { x: 1, y: 1 };
    }
    if (name === "prepareField") {
      this.at = Number(args[0]) - 1;
      return args[1] ? "insert" : "done";
    }
    if (name === "fieldValue") return e?.value ?? "";
    if (name === "chooseOption") {
      if (e) e.value = String(args[1]);
      this.log.push(`выбрано «${args[1]}» в ${e?.name}`);
      return { chosen: args[1] };
    }
    if (/innerWidth/.test(code)) return { width: 1280, height: 900, x: 0, y: 0, scale: 1 };
    return undefined;
  }
}
