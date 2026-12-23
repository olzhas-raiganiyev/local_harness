import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
import { documentsEnvState, documentsProject, ENV_MARK, envPython, lockHash, wrapLine } from "./documents.js";
import { defaultSandbox, noSandbox } from "./sandbox.js";

const evals = fileURLToPath(new URL("../../../evals/tasks-docs/", import.meta.url));
// окружение разработчика: uv sync --project packages/tools/python
const env = join(documentsProject(), ".venv");
const ready = existsSync(envPython(env));
const seatbelt = defaultSandbox().kind === "seatbelt";

let ws: Ws;
afterEach(() => ws?.cleanup());

const put = (rel: string, name: string) => {
  const p = join(ws.dir, name);
  copyFileSync(join(evals, rel), p);
  return p;
};
/** Создать файл скриптом на Python из того же окружения. */
const make = (name: string, code: string) => {
  const p = join(ws.dir, name);
  execFileSync(envPython(env), ["-I", "-c", code, p]);
  return p;
};
const read = (path: string, extra = {}) => ws.run("read_file", { path, ...extra });

describe("read_file: документы без Python", () => {
  beforeEach(() => {
    ws = makeWs({ sandbox: noSandbox });
  });

  it("окружения нет — говорит, как установить", async () => {
    const r = await read(ws.file("a.pdf", "%PDF-1.4"));
    expect(r.isError).toBe(true);
    expect(r.content).toContain("harness docs install");
  });

  it("старый формат — просит пересохранить", async () => {
    const r = await read(ws.file("a.xls", "\xd0\xcf"));
    expect(r).toMatchObject({ isError: true });
    expect(r.content).toContain("пересохранить");
  });

  it("перенос длинных строк ничего не теряет", () => {
    const text = "слово ".repeat(300).trim();
    const lines = wrapLine(text);
    expect(lines.every((l) => l.length <= 400)).toBe(true);
    expect(lines.join(" ")).toBe(text);
    expect(wrapLine("я".repeat(900)).join("")).toBe("я".repeat(900));
    expect(wrapLine("")).toEqual([""]);
  });

  it("состояние окружения: нет, устарело, готово", () => {
    const dir = join(ws.dir, "env");
    expect(documentsEnvState(dir)).toBe("missing");
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(envPython(dir), "");
    expect(documentsEnvState(dir)).toBe("outdated");
    writeFileSync(join(dir, ENV_MARK), "другой");
    expect(documentsEnvState(dir)).toBe("outdated");
    writeFileSync(join(dir, ENV_MARK), `${lockHash()}\n`);
    expect(documentsEnvState(dir)).toBe("ready");
  });

  it("скрипт завис или сломан — ошибка, а не зависание или пустой документ", async () => {
    const dir = join(ws.dir, "env");
    mkdirSync(join(dir, "bin"), { recursive: true });
    const fake = (body: string) => {
      writeFileSync(envPython(dir), `#!/bin/sh\n${body}\n`);
      chmodSync(envPython(dir), 0o755);
    };
    const file = ws.file("a.pdf", "%PDF-1.4");
    ws.cleanup = (
      (clean) => () =>
        clean()
    )(ws.cleanup);
    const own = makeWs({ sandbox: noSandbox, documentsEnv: dir });
    try {
      copyFileSync(file, join(own.dir, "a.pdf"));
      const path = join(own.dir, "a.pdf");
      fake("echo 'нет модуля' >&2; exit 1");
      expect((await own.run("read_file", { path })).content).toContain("нет модуля");
      fake("kill -XCPU $$");
      expect((await own.run("read_file", { path })).content).toContain("слишком сложный");
      // ошибка не запомнилась
      fake(`echo '{"text":"ок","kind":"PDF","count":1}'`);
      expect((await own.run("read_file", { path })).content).toContain("ок");
    } finally {
      own.cleanup();
    }
  });
});

describe.runIf(ready)("read_file: документы", () => {
  beforeEach(() => {
    ws = makeWs({ documentsEnv: env });
  });

  it("docx: заголовки, списки, таблица, колонтитулы", async () => {
    const r = await read(put("edit-01-letter-docx/fixture/letter.docx", "l.docx"));
    expect(r.isError).toBeUndefined();
    for (const s of [
      "# Коммерческое предложение",
      "Компания ТОО «Вектор» предлагает",
      "- Гарантия",
      "| Кресло | 54 500 | 3 дня |",
      "ТОО «Вектор» · исх. № 214",
    ])
      expect(r.content).toContain(s);
    expect(r.metadata).toMatchObject({ document: { kind: "Word" }, from: 1 });
  });

  it("docx: правки, скрытый текст, сноски и комментарии", async () => {
    const p = make(
      "t.docx",
      `import sys,docx
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls
d=docx.Document(); p=d.add_paragraph("цена ")
p._p.append(parse_xml('<w:del %s w:id="1"><w:r><w:delText>100</w:delText></w:r></w:del>'%nsdecls("w")))
p._p.append(parse_xml('<w:ins %s w:id="2"><w:r><w:t>200</w:t></w:r></w:ins>'%nsdecls("w")))
p._p.append(parse_xml('<w:moveFrom %s w:id="3"><w:r><w:t>300</w:t></w:r></w:moveFrom>'%nsdecls("w")))
r=p.add_run("тайна"); r.font.hidden=True
d.add_comment(p.runs[0],"проверить цену","Анна")
d.save(sys.argv[1])`,
    );
    const { content } = await read(p);
    expect(content).toContain("цена 200 [скрытый текст: тайна]");
    expect(content).not.toMatch(/100|300/);
    expect(content).toContain("Анна: проверить цену");
  });

  it("xlsx: адреса ячеек, формулы, скрытый лист, даты", async () => {
    const p = make(
      "b.xlsx",
      `import sys,openpyxl,datetime
b=openpyxl.Workbook(); s=b.active; s.title="Счёт"
s["B3"]=datetime.date(2026,3,1); s["C3"]="=1+1"; s["D3"]="a|b"
h=b.create_sheet("Тайный"); h.sheet_state="hidden"; h["A1"]=1.50
b.save(sys.argv[1])`,
    );
    const { content } = await read(p);
    expect(content).toContain("| 3 |  | 2026-03-01 | =1+1 → (значение не сохранено) | a\\|b |");
    expect(content).toContain("## Лист «Тайный», скрытый");
    expect(content).toContain("| 1 | 1.5 |");
  });

  it("pptx: номера слайдов, таблица, заметки", async () => {
    const { content } = await read(put("read-05-deck-pptx/fixture/deck.pptx", "d.pptx"));
    expect(content).toContain("PowerPoint, слайдов: 6");
    expect(content).toContain("## Слайд 4: Смета");
    expect(content).toContain("| Разработка | 14,5 |");
    expect(content).toMatch(/\[Заметки докладчика\]\n\s*\d+\tВслух: пилот/);
  });

  it("pdf: страницы, чтение по частям собирает весь текст, вывод не обрезан посередине", async () => {
    const path = put("read-01-contract-pdf/fixture/contract.pdf", "c.pdf");
    let offset = 1;
    let all = "";
    let calls = 0;
    for (;;) {
      const r = await read(path, { offset });
      expect(r.content).not.toContain("обрезано");
      all += r.content;
      calls++;
      const { to, lines } = r.metadata as { to: number; lines: number };
      if (to >= lines) break;
      expect(r.content).toContain(`offset=${to + 1}`);
      offset = to + 1;
    }
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThan(6);
    for (const s of ["1 280 000", "45 дней", "0,05 %", "31 января 2028"]) expect(all).toContain(s);
    expect((await read(path, { offset: 9999 })).content).toContain("за концом");
  });

  it("скан: сказано, что текста нет", async () => {
    const { content } = await read(put("image-02-scan-pdf/fixture/act.pdf", "a.pdf"));
    expect(content).toContain("вероятно, скан");
  });

  it("битые, пустые, подменённые и запароленные файлы — понятная ошибка", async () => {
    const cases: [string, string, string][] = [
      ["bad.docx", "это не архив", "повреждён"],
      ["empty.xlsx", "", "повреждён"],
      ["bad.pdf", "не pdf", "повреждён"],
    ];
    for (const [name, text, want] of cases) {
      const r = await read(ws.file(name, text));
      expect(r.isError, name).toBe(true);
      expect(r.content, name).toContain(want);
      expect(r.content, name).not.toContain("Traceback");
    }
    const ole = join(ws.dir, "locked.docx");
    writeFileSync(ole, Buffer.from("d0cf11e0a1b11ae1000000", "hex"));
    expect((await read(ole)).content).toContain("защищён паролем");
    const zip = make(
      "other.pptx",
      "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w');z.writestr('a','b');z.close()",
    );
    expect((await read(zip)).content).toContain("повреждён");
  });

  it("запароленный PDF — просит снять защиту", async () => {
    const id = "00".repeat(16);
    const objs = [
      "<</Type/Catalog/Pages 2 0 R>>",
      "<</Type/Pages/Kids[]/Count 0>>",
      `<</Filter/Standard/V 1/R 2/O<${"11".repeat(32)}>/U<${"22".repeat(32)}>/P -4>>`,
    ];
    let pdf = "%PDF-1.4\n";
    const at = objs.map((o, i) => {
      const n = pdf.length;
      pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
      return n;
    });
    const xref = pdf.length;
    pdf += `xref\n0 4\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
    pdf += `trailer\n<</Size 4/Root 1 0 R/Encrypt 3 0 R/ID[<${id}><${id}>]>>\nstartxref\n${xref}\n%%EOF\n`;
    const r = await read(ws.file("p.pdf", pdf));
    expect(r).toMatchObject({ isError: true });
    expect(r.content).toContain("защищён паролем");
  });

  it("zip-бомба отклоняется до распаковки", async () => {
    const p = make(
      "bomb.docx",
      `import sys,zipfile
z=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED); b=bytes(50*2**20)
for i in range(9): z.writestr(f"{i}.xml",b)
z.close()`,
    );
    const started = Date.now();
    const r = await read(p);
    expect(r.content).toContain("слишком велик");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("большая таблица: ограничена, но начало и предупреждение на месте", async () => {
    const p = make(
      "big.xlsx",
      `import sys,openpyxl
b=openpyxl.Workbook(write_only=True); s=b.create_sheet("Много")
for i in range(20500): s.append([i,"строка"])
b.save(sys.argv[1])`,
    );
    const r = await read(p);
    expect(r.content).toContain("| 1 | 0 | строка |");
    const last = (r.metadata as { lines: number }).lines;
    expect((await read(p, { offset: last })).content).toContain("показаны первые 20000 строк");
  }, 30_000);

  it("повторное чтение — из кэша, изменённый файл того же размера — заново", async () => {
    const dir = join(ws.dir, "env");
    mkdirSync(join(dir, "bin"), { recursive: true });
    const log = join(ws.dir, "runs");
    // «python» отдаёт содержимое файла и считает запуски; путь к файлу — четвёртый аргумент
    writeFileSync(
      envPython(dir),
      `#!/bin/sh\necho x >> "${log}"\necho "{\\"text\\":\\"$(cat "$4")\\",\\"kind\\":\\"PDF\\",\\"count\\":1}"\n`,
    );
    chmodSync(envPython(dir), 0o755);
    const own = makeWs({ sandbox: noSandbox, documentsEnv: dir });
    try {
      const p = own.file("a.pdf", "раз");
      const go = async () => (await own.run("read_file", { path: p })).content;
      expect(await go()).toContain("раз");
      expect(await go()).toContain("раз");
      expect(readFileSync(log, "utf8")).toBe("x\n");
      own.file("a.pdf", "два");
      utimesSync(p, new Date(), new Date(Date.now() + 5000));
      expect(await go()).toContain("два");
    } finally {
      own.cleanup();
    }
  });

  // подменяем python сценарием, который пробует выйти за границы: проверяем саму песочницу
  it.runIf(seatbelt)("процесс чтения не видит чужие файлы и сеть и не пишет наружу", async () => {
    const fake = join(ws.dir, "env");
    mkdirSync(join(fake, "bin"), { recursive: true });
    const out = join(homedir(), `harness-doc-escape-${process.pid}`);
    // файл в домашней папке, который точно есть, но агенту не положен
    const secret = fileURLToPath(new URL("../../../README.md", import.meta.url));
    writeFileSync(
      envPython(fake),
      `#!/bin/bash
w=нет; (echo x > "${out}") 2>/dev/null && w=да
r=нет; cat "${secret}" >/dev/null 2>&1 && r=да
n=да; (exec 3<>/dev/tcp/127.0.0.1/9) 2>&1 | grep -q 'not permitted' && n=нет
echo "{\\"text\\":\\"запись=$w чтение=$r сеть=$n\\",\\"kind\\":\\"PDF\\",\\"count\\":1}"
`,
    );
    chmodSync(envPython(fake), 0o755);
    try {
      for (const [sandbox, want] of [
        [defaultSandbox(), "запись=нет чтение=нет сеть=нет"],
        // контроль: без песочницы тот же сценарий выходит наружу
        [noSandbox, "запись=да чтение=да сеть=да"],
      ] as const) {
        const own = makeWs({ documentsEnv: fake, sandbox });
        try {
          const r = await own.run("read_file", { path: own.file("a.pdf", "%PDF-1.4") });
          expect(r.content).toContain(want);
          expect(existsSync(out)).toBe(sandbox === noSandbox);
        } finally {
          own.cleanup();
        }
      }
    } finally {
      rmSync(out, { force: true });
    }
  });
});
