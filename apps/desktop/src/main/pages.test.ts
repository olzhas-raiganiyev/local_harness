import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("__tests__/pages-app.mjs", import.meta.url));
const built = existsSync(new URL("../../dist/main/agent-pages.js", import.meta.url));
const electron = (() => {
  try {
    return createRequire(import.meta.url)("electron") as string;
  } catch {
    return "";
  }
})();

/** Страницы агента в настоящем Electron, окно прозрачное и на нажатия не отвечает. */
async function run() {
  const data = mkdtempSync(join(tmpdir(), "harness-pages-"));
  const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env;
  const child = spawn(electron, [script, "--host-resolver-rules=MAP *.test 127.0.0.1"], {
    env: { ...env, PAGES_DATA: data },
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

describe.skipIf(!built || !existsSync(electron))("страница в панели «Браузер» (P5-06)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: разобранный JSON из __tests__/pages-app.mjs
  let r: any;
  beforeAll(async () => {
    r = await run();
  }, 30_000);

  it("скрытая и открытая в панели страница для сайта одной ширины", () => {
    expect(r.error).toBeUndefined();
    expect(r.hidden.size).toEqual([1280, 900]);
    expect(r.hidden.state.pages[0]).toMatchObject({ chat: "чат", title: "Проба", human: false, back: false });
    expect(r.shown).toMatchObject({ size: [1280, 1600], inWindow: true, shot: true });
  });

  it("агент попадает туда же, куда и без панели, место нажатия подсвечено", () => {
    expect(r.hidden.count).toBe(1);
    expect(r.shown).toMatchObject({ mark: 1, count: 2, markGone: true, agentInFrame: "нажат фрейм" });
  });

  it("пока управляет агент, нажатия человека не проходят — и во фрейм с чужого сайта", () => {
    expect(r.shown.afterHuman).toEqual([2, null]);
    expect(r.shown.nudges).toBe(2);
  });

  it("на вопрос страницы отвечает агент, системного окна нет (BUG-038)", () => {
    expect(r.dialog).toEqual({ agent: true, boxes: 0 });
  });

  it("страница агента не держит фокус: он возвращается окну, но неактивное окно вперёд не выходит", () => {
    expect(r.focus).toEqual([0, 1, 2]);
    expect(r.human.focus).toEqual([1, 0]);
  });

  it("управляет человек: страница в натуральную величину, форма уходит, агент ждёт", () => {
    expect(r.human).toMatchObject({
      size: [560, 700],
      state: true,
      refused: "Страницей сейчас управляет пользователь",
      sent: true,
      back: true,
    });
    expect(r.human.url).toMatch(/\/$/);
    expect(r.back).toEqual({ size: [1280, 1600], held: true });
    expect(r.controls).toEqual(['Host.control {"human":true}', 'Host.control {"human":false}']);
  });

  it("другой чат или закрытое окно — страница живёт в скрытом, управление у агента", () => {
    expect(r.other).toEqual([1280, 900]);
    expect(r.closed).toEqual({ alive: true, size: [1280, 900], human: false });
  });

  it("под меню вместо страницы её снимок", () => {
    expect(r.shown.cover).toBe("data:image/png;");
  });

  it("«Очистить данные»: страниц и куки нет", () => {
    expect(r.cookieBefore).toBe(true);
    expect(r.clear.pages).toBe(0);
    expect(r.clear.state).toEqual({ pages: [], last: {} });
    expect(r.clear.closed).toEqual(['Host.closed {"reason":"пользователь очистил данные браузера"}']);
    expect(r.clear.cookie).toBe("GET /clean");
  });
});
