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

/** Документы в настоящем Electron, окно прозрачное и на нажатия не отвечает. */
async function run() {
  const data = realpathSync(mkdtempSync(join(tmpdir(), "harness-docs-")));
  const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env;
  const child = spawn(
    electron,
    [file("__tests__/docs-app.mjs"), "--host-resolver-rules=MAP *.test 127.0.0.1"],
    {
      env: {
        ...env,
        DOCS_DATA: data,
        DOCS_PDF: file("../../../../evals/tasks-docs/read-02-report-pdf/fixture/report.pdf"),
      },
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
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

describe.skipIf(!built || !existsSync(electron))("документы вкладками (U-04)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: разобранный JSON из __tests__/docs-app.mjs
  let r: any;
  beforeAll(async () => {
    r = await run();
  }, 30_000);

  it("чужой путь не открывается: вне папки чата, по ссылке наружу, папка, из другого чата", () => {
    expect(r.error).toBeUndefined();
    expect(r.refused).toEqual(["чужой", "ссылка", "скрипта", "нет", "из другого чата"]);
    expect(r).toMatchObject({ picked: "markdown", same: true });
  });

  it("страница из файла работает, но в сеть не выходит ни одним способом", () => {
    expect(r.closed).toMatchObject({ hits: [], color: "rgb(1, 2, 3)", title: "Отчёт" });
    expect(r.closed.asked).toEqual(["site.test", "127.0.0.1"]);
    expect(r.closed.links).toContain("http://site.test/go");
    expect(r.closed.got).toMatchObject({ сосед: "[1]", память: "есть", сайт: "отказ", "этот Mac": "отказ" });
  });

  it("скрытые файлы, чужие файлы и ссылки наружу странице не отдаём", () => {
    const { скрытый, наружу, ссылка, диск } = r.closed.got;
    expect([скрытый, наружу, ссылка, диск]).toEqual(["отказ 404", "отказ 404", "отказ 404", "отказ"]);
  });

  it("с интернетом страница видна целиком, но соседние файлы прочитать не может, а этот Mac закрыт", () => {
    expect(r.online.hits).toContain("GET http://site.test/img");
    expect(r.online.hits.join()).not.toContain("/local");
    expect(r.online.color).toBe("rgb(1, 2, 3)");
    expect(r.online.got).toMatchObject({ сосед: "отказ", картинка: "только видна", "этот Mac": "отказ" });
    expect(r.again).toEqual({ memory: "есть", hits: [] });
  });

  it("файл изменился — вкладка обновилась один раз, на посторонние файлы не отвечает", () => {
    expect(r.changed).toEqual({ color: "rgb(9, 8, 7)", times: 1 });
  });

  it("PDF открывается, в нём работает поиск; видна только одна страница", () => {
    expect(r.pdf).toEqual({ page: 1, visible: 1, found: 1 });
  });

  it("окно получает картинку, но не PDF; закрытые вкладки страниц не оставляют", () => {
    expect(r.window).toEqual(["видна", "нет", "нет"]);
    expect(r.left).toBe(0);
  });
});
