import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { toWireMessages } from "./chat-completions.js";

it("картинка с диска уходит data-ссылкой; удалённая — текстом", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-wire-"));
  try {
    const file = join(dir, "a.jpg");
    writeFileSync(file, "abc");
    const image = (f: string) => ({ type: "image_file" as const, file: f, tokens: 5 });
    const [m] = toWireMessages([
      {
        role: "tool",
        toolCallId: "c1",
        content: [{ type: "text", text: "т" }, image(file), image(join(dir, "нет.jpg"))],
      },
    ]);
    expect(m).toEqual({
      role: "tool",
      tool_call_id: "c1",
      content: [
        { type: "text", text: "т" },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,YWJj" } },
        { type: "text", text: "[картинка больше недоступна: открой файл заново]" },
      ],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
