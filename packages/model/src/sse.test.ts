import { describe, expect, it } from "vitest";
import { readSseData } from "./sse.js";

function streamOf(parts: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      for (const p of parts) c.enqueue(p);
      c.close();
    },
  });
}

async function collect(parts: Uint8Array[]): Promise<string[]> {
  const out: string[] = [];
  for await (const d of readSseData(streamOf(parts))) out.push(d);
  return out;
}

describe("readSseData", () => {
  it("кириллица, разрезанная посередине символа между чанками", async () => {
    const bytes = new TextEncoder().encode('data: {"t":"привет"}\n\n');
    const cut = bytes.indexOf(0xd0, 15) + 1; // внутри двухбайтовой буквы
    expect(await collect([bytes.slice(0, cut), bytes.slice(cut)])).toEqual(['{"t":"привет"}']);
  });

  it("CRLF, комментарии, многострочный data, хвост без пустой строки", async () => {
    const text = ": ping\r\ndata: a\r\ndata: b\r\n\r\ndata: [DONE]";
    expect(await collect([new TextEncoder().encode(text)])).toEqual(["a\nb", "[DONE]"]);
  });
});
