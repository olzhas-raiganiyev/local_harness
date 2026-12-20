import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest, ChatResult, ModelClient, StreamEvent } from "@harness/core";
import type { Io } from "../config.js";

export interface Reply {
  text?: string;
  calls?: Array<{ name: string; args: Record<string, unknown> }>;
  fail?: string;
}

/** Модель по сценарию; функция получает запрос, чтобы ответ зависел от рабочей папки. */
export function fakeModel(
  script: (req: ChatRequest, i: number) => Reply,
): ModelClient & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  let n = 0;
  async function* stream(req: ChatRequest): AsyncGenerator<StreamEvent, ChatResult> {
    requests.push(req);
    const r = script(req, n++);
    if (r.fail) throw new Error(r.fail);
    if (r.text) yield { type: "text", delta: r.text };
    const result: ChatResult = {
      content: r.text ?? "",
      reasoning: "",
      toolCalls: (r.calls ?? []).map((c, i) => ({
        id: `call_${n}_${i}`,
        name: c.name,
        arguments: JSON.stringify(c.args),
      })),
      finishReason: r.calls?.length ? "tool_calls" : "stop",
      usage: { promptTokens: 100 + n, completionTokens: 10 },
      timings: { ttftMs: 1, totalMs: 2 },
    };
    yield { type: "done", result };
    return result;
  }
  return {
    requests,
    stream,
    async chat(req) {
      const g = stream(req);
      for (;;) {
        const x = await g.next();
        if (x.done) return x.value;
      }
    },
  };
}

export function captureIo(): Io & { stdout: () => string; stderr: () => string } {
  let out = "";
  let err = "";
  return {
    tty: false,
    out: (s) => {
      out += s;
    },
    err: (s) => {
      err += s;
    },
    stdout: () => out,
    stderr: () => err,
  };
}

export function tempDir(prefix: string): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Рабочая папка из system-промпта: «Рабочая папка: /x» или «в рабочей папке /x». */
export function cwdOf(req: ChatRequest): string {
  const sys = req.messages[0];
  const text = sys && typeof sys.content === "string" ? sys.content : "";
  return text.match(/(?:Рабочая папка: |в рабочей папке )(\S+?)\.?(?:\n|$)/)?.[1] ?? "";
}
