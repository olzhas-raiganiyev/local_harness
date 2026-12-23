import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
import { documentsProject, envPython } from "./documents.js";
import { noSandbox } from "./sandbox.js";

const env = join(documentsProject(), ".venv");
const ready = existsSync(envPython(env)) && existsSync("/Applications/LibreOffice.app");

/** Настоящий LibreOffice в настоящей песочнице (BUG-031): поддельный конвертер его сбой не показал. */
describe.skipIf(!ready || process.platform !== "darwin")("LibreOffice", () => {
  let store: Ws;
  let ws: Ws;
  beforeEach(() => {
    store = makeWs({ sandbox: noSandbox });
    ws = makeWs({ documentsEnv: env, imageDir: join(store.dir, "i") });
  });
  afterEach(() => {
    ws.cleanup();
    store.cleanup();
  });

  it("все страницы docx и слайды pptx, продолжение по offset", async () => {
    const script = [
      "import sys",
      "from docx import Document",
      "from pptx import Presentation",
      "d = Document(); d.add_paragraph('один'); d.add_page_break(); d.add_paragraph('два'); d.save(sys.argv[1])",
      "p = Presentation()",
      "for n in range(5): p.slides.add_slide(p.slide_layouts[0]).shapes.title.text = str(n)",
      "p.save(sys.argv[2])",
    ].join("\n");
    const docx = join(ws.dir, "Отчёт за май.docx");
    const pptx = join(ws.dir, "a.pptx");
    execFileSync(envPython(env), ["-I", "-c", script, docx, pptx]);
    const [d, p] = await Promise.all([docx, pptx].map((path) => ws.run("read_file", { path, view: true })));
    expect(d?.content).toBe("[Отчёт за май.docx: страницы 1–2 из 2]");
    expect(d?.images).toHaveLength(2);
    expect(p?.content).toContain("страницы 1–4 из 5]\n… Дальше: view: true, offset=5");
    const last = await ws.run("read_file", { path: pptx, view: true, offset: 5 });
    expect(last.content).toBe("[a.pptx: страница 5 из 5]");
  }, 90_000);
});
