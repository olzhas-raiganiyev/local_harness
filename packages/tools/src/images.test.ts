import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
import { documentsProject, envPython, imageTokens, MAX_IMAGES } from "./documents.js";
import { noSandbox } from "./sandbox.js";

const evals = fileURLToPath(new URL("../../../evals/tasks-docs/", import.meta.url));
const env = join(documentsProject(), ".venv");
const ready = existsSync(envPython(env));
const mac = process.platform === "darwin";

let ws: Ws;
let store: Ws;
beforeEach(() => {
  store = makeWs({ sandbox: noSandbox });
  ws = makeWs({ documentsEnv: env, imageDir: join(store.dir, "images") });
});
afterEach(() => {
  ws.cleanup();
  store.cleanup();
});

/** Создать файл скриптом на Python (Pillow, pypdfium2): путь — sys.argv[1]. */
const make = (name: string, code: string) => {
  const p = join(ws.dir, name);
  execFileSync(envPython(env), ["-I", "-c", `import sys\nfrom PIL import Image\n${code}`, p]);
  return p;
};
/** Размер и цвет точки сохранённой копии. */
const pixel = (file: string, x: number, y: number) =>
  JSON.parse(
    execFileSync(envPython(env), [
      "-I",
      "-c",
      "import sys,json\nfrom PIL import Image\ni=Image.open(sys.argv[1]);print(json.dumps([i.size,i.getpixel((int(sys.argv[2]),int(sys.argv[3])))]))",
      file,
      String(x),
      String(y),
    ]).toString(),
  ) as [[number, number], [number, number, number]];
const read = (path: string, extra = {}) => ws.run("read_file", { path, ...extra });
const PDF_SCANS = (n: number) =>
  `p=[Image.new("RGB",(850,1100),(i*20,90,90)) for i in range(${n})]\np[0].save(sys.argv[1],"PDF",save_all=True,append_images=p[1:])`;

it("оценка токенов: квадраты 32×32", () => {
  expect(imageTokens(1088, 1536)).toBe(34 * 48 + 2);
  expect(imageTokens(1, 1)).toBe(3);
});

describe("модель не видит картинок", () => {
  it("картинка — понятный отказ, даже если окружение не установлено", async () => {
    const own = makeWs({ sandbox: noSandbox, vision: false });
    try {
      const r = await own.run("read_file", { path: own.file("a.png", "x") });
      expect(r).toMatchObject({ isError: true });
      expect(r.content).toContain("не видит картинок");
    } finally {
      own.cleanup();
    }
  });

  it.runIf(ready)("скан — текст и пояснение, картинок нет (через воркер)", async () => {
    const own = makeWs({ documentsEnv: env, vision: false });
    try {
      const p = join(own.dir, "a.pdf");
      copyFileSync(join(evals, "image-02-scan-pdf/fixture/act.pdf"), p);
      const r = await own.run("read_file", { path: p });
      expect(r.isError).toBeUndefined();
      expect(r.images).toBeUndefined();
      expect(r.content).toContain("Страницы 1, 2 — сканы. Текущая модель не видит картинок");
    } finally {
      own.cleanup();
    }
  });
});

describe.runIf(ready)("read_file: картинки", () => {
  it("png → уменьшенная копия вне рабочей папки, повтор — тот же файл", async () => {
    const p = join(ws.dir, "r.png");
    copyFileSync(join(evals, "image-01-receipt/fixture/receipt.png"), p);
    const r = await read(p);
    expect(r.content).toBe("[Картинка r.png, 900×1100]");
    expect(r).not.toHaveProperty("rawImages");
    const im = r.images?.[0];
    expect(im).toMatchObject({ width: 900, height: 1100, tokens: imageTokens(900, 1100) });
    expect(im?.file.startsWith(join(store.dir, "images"))).toBe(true);
    expect(statSync(im?.file ?? "").mode & 0o777).toBe(0o600);
    expect((await read(p)).images?.[0]?.file).toBe(im?.file);
  });

  it("большое фото уменьшается, поворот из EXIF учтён", async () => {
    const p = make(
      "f.jpg",
      `i=Image.new("RGB",(4000,3000),"red"); i.paste("blue",(0,0,400,3000))
e=i.getexif(); e[274]=6; i.save(sys.argv[1],exif=e)`,
    );
    const r = await read(p);
    expect(r.content).toMatch(/3000×4000, показана уменьшенной до/);
    const im = r.images?.[0];
    expect(im?.height).toBeGreaterThan(im?.width ?? 0);
    expect(im?.tokens).toBeLessThan(1800);
    // синяя полоса слева после поворота по часовой оказывается сверху
    const [, top] = pixel(im?.file ?? "", 500, 20);
    expect(top[2]).toBeGreaterThan(200);
  });

  it("длинный снимок экрана остаётся широким; прозрачный фон — белый", async () => {
    const long = await read(make("l.png", `Image.new("RGB",(1000,10000),"white").save(sys.argv[1])`));
    expect(long.images?.[0]?.width).toBeGreaterThan(350);
    const clear = await read(make("t.png", `Image.new("RGBA",(50,50),(0,0,0,0)).save(sys.argv[1])`));
    expect(pixel(clear.images?.[0]?.file ?? "", 25, 25)[1]).toEqual([255, 255, 255]);
  });

  it.runIf(mac)("heic с телефона", async () => {
    const png = make("h.png", `Image.new("RGB",(640,480),"green").save(sys.argv[1])`);
    const heic = join(ws.dir, "h.heic");
    execFileSync("sips", ["-s", "format", "heic", png, "--out", heic], { stdio: "ignore" });
    expect((await read(heic)).images?.[0]).toMatchObject({ width: 640, height: 480 });
  });

  it("битая и слишком большая — понятная ошибка", async () => {
    expect((await read(ws.file("b.png", "не картинка"))).content).toContain("повреждён");
    const huge = make("b.gif", `Image.new("P",(20000,6000)).save(sys.argv[1])`);
    const r = await read(huge);
    expect(r).toMatchObject({ isError: true });
    expect(r.content).toContain("слишком большая");
  });

  it("скан: страницы картинками, лишние — следующим вызовом", async () => {
    const p = make("s.pdf", PDF_SCANS(6));
    const first = await read(p);
    expect(first.images).toHaveLength(MAX_IMAGES);
    expect(first.content).toContain("страницы: 1, 2, 3, 4]");
    const { to } = first.metadata as { to: number };
    const second = await read(p, { offset: to + 1 });
    expect(second.images).toHaveLength(2);
    expect(second.content).toContain("страницы: 5, 6]");
    // это действительно пятая страница
    const [size, rgb] = pixel(second.images?.[0]?.file ?? "", 10, 10);
    expect(size[1]).toBeGreaterThan(size[0]);
    expect(Math.abs(rgb[0] - 80)).toBeLessThan(6);
  });

  it("обычный PDF — без картинок; пустая страница — не скан", async () => {
    const p = join(ws.dir, "c.pdf");
    copyFileSync(join(evals, "read-01-contract-pdf/fixture/contract.pdf"), p);
    expect((await read(p)).images).toBeUndefined();
    const blank = make(
      "e.pdf",
      "import pypdfium2 as p\nd=p.PdfDocument.new(); d.new_page(595,842); d.save(sys.argv[1])",
    );
    const r = await read(blank);
    expect(r.content).toContain("[пустая страница]");
    expect(r.images).toBeUndefined();
  });

  it("в окружении нет нового пакета — просит обновить, а не винит файл", () => {
    const script = join(documentsProject(), "read_document.py");
    const p = make("a.png", `Image.new("RGB",(10,10)).save(sys.argv[1])`);
    const code = `import sys,runpy\nsys.modules["pi_heif"]=None\nsys.argv=sys.argv[1:]\nrunpy.run_path(sys.argv[0],run_name="__main__")`;
    const out = execFileSync(envPython(env), ["-I", "-c", code, script, p, "--images"]).toString();
    expect(JSON.parse(out).error).toContain("harness docs install");
  });

  it("картинки не сохраняются в рабочую папку", async () => {
    mkdirSync(join(ws.dir, "sub"));
    const p = make("sub/a.png", `Image.new("RGB",(10,10)).save(sys.argv[1])`);
    const { images } = await read(p);
    expect(readFileSync(images?.[0]?.file ?? "").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(execFileSync("ls", ["-R", ws.dir]).toString()).not.toContain(".jpg");
  });
});
