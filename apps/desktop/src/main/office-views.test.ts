import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const built = existsSync(file("../../dist/main/doc-views.js"));
const electron = (() => {
  try {
    return createRequire(import.meta.url)("electron") as string;
  } catch {
    return "";
  }
})();
const pdf = (task: string, name: string) => file(`../../../../evals/tasks-docs/${task}/fixture/${name}.pdf`);

/** Настоящий Electron, окно прозрачное и на нажатия не отвечает; вместо LibreOffice — готовые PDF. */
async function run() {
  const data = realpathSync(mkdtempSync(join(tmpdir(), "harness-office-")));
  const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env;
  const child = spawn(electron, [file("__tests__/office-app.mjs")], {
    env: {
      ...env,
      DOCS_DATA: data,
      DOCS_PDF: pdf("read-02-report-pdf", "report"),
      DOCS_PDF2: pdf("image-02-scan-pdf", "act"),
    },
    stdio: ["ignore", "pipe", "ignore"],
  });
  let text = "";
  child.stdout.on("data", (d: Buffer) => {
    text += d.toString("utf8");
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 25_000);
  await new Promise((r) => child.once("close", r));
  clearTimeout(timer);
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  return JSON.parse(/ИТОГ (.*)/.exec(text)?.[1] ?? '{"error": "Electron ничего не ответил"}');
}

describe.skipIf(!built || !existsSync(electron))("документы Office вкладками (U-05)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: разобранный JSON из __tests__/office-app.mjs
  let r: any;
  beforeAll(async () => {
    r = await run();
  }, 30_000);

  it("нет LibreOffice или связи — причина словами, пустая страница не показывается", () => {
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ foreign: null, kind: "office", before: 0 });
    expect(r.missing).toEqual({ problem: "нужен LibreOffice", need: "libreoffice" });
    expect(r.broken).toEqual({ problem: "связь оборвалась" });
  });

  it("готовый PDF виден под именем документа; сам файл и соседей по адресу вкладки не взять", () => {
    expect(r.ready).toBeNull();
    expect(r.pages).toBe(5);
    expect(r.url).toBe("/Письмо № 5.pdf");
    for (const got of r.others) expect(got).not.toBe(200);
  });

  it("файл изменился — один сигнал окну, после перевода страницы новые", () => {
    expect(r.changed).toBe(1);
    expect([r.pages, r.after]).toEqual([5, 2]);
  });

  it("книга приходит таблицей, CSV читается без перевода; закрытые вкладки страниц не оставляют", () => {
    expect(r.table).toEqual({ sheets: [], styles: [] });
    expect(r.notTable.problem).toBeTruthy();
    expect(r.csv).toEqual(["table", "a;b\n1;2\n", expect.any(String)]);
    expect(r.asked).not.toContain("pdf a.csv");
    expect(r.left).toBe(0);
  });
});
