import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { documentsProject, envPython } from "@harness/tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { builtinSkillsDir, renderSkills, SkillStore } from "./skills.js";

const env = join(documentsProject(), ".venv");
const evals = fileURLToPath(new URL("../../../evals/tasks-docs/", import.meta.url));
let root: string;
let skills: SkillStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harness-builtin-"));
  skills = new SkillStore({ dir: join(root, "own"), builtin: builtinSkillsDir() });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (base: string, name: string, description: string) => {
  mkdirSync(join(base, name), { recursive: true });
  writeFileSync(join(base, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nТело\n`);
};
const NAMES = ["docx", "pdf", "pptx", "xlsx"];

describe("встроенные навыки", () => {
  it("все четыре в списке, коротко, тело открывается целиком", () => {
    const list = skills.list(root);
    expect(list.map((s) => [s.name, s.source])).toEqual(NAMES.map((n) => [n, "builtin"]));
    expect(renderSkills(list)?.length).toBeLessThan(600);
    for (const n of NAMES) {
      const r = skills.view({ name: n }, root);
      expect(r).toMatchObject({ isError: false, content: expect.stringContaining("## Verification") });
      expect(r.content).not.toContain("… [обрезано]");
    }
  });

  it("свой навык главнее встроенного, проектный его не подменяет", () => {
    put(join(root, ".harness", "skills"), "docx", "чужой");
    expect(skills.list(root)[0]).toMatchObject({ name: "docx", source: "builtin" });
    put(join(root, "own"), "docx", "свой");
    expect(skills.list(root)[0]).toMatchObject({ name: "docx", source: "user" });
  });

  it("агент не правит и не заслоняет встроенный", () => {
    const patch = skills.manage({ action: "patch", name: "docx", description: "x" }, root);
    expect(patch).toMatchObject({ isError: true, content: expect.stringContaining("встроенный") });
    const create = skills.manage({ action: "create", name: "docx", description: "x", content: "y" }, root);
    expect(create).toMatchObject({ isError: true, content: expect.stringContaining("docx-notes") });
    expect(existsSync(join(root, "own"))).toBe(false);
  });
});

/** Примеры навыков малая модель копирует дословно, поэтому каждый обязан работать. */
describe.skipIf(!existsSync(envPython(env)))("примеры из навыков выполняются", () => {
  const blocks = (name: string) =>
    [
      ...readFileSync(join(builtinSkillsDir(), name, "SKILL.md"), "utf8").matchAll(
        /```python\n([\s\S]*?)```/g,
      ),
    ].map((m) => m[1] ?? "");
  const run = (code: string) =>
    execFileSync(envPython(env), ["-B", "-c", code], {
      cwd: root,
      env: { PYTHONPATH: documentsProject(), LANG: "en_US.UTF-8" },
      encoding: "utf8",
    });
  const read = (name: string) =>
    JSON.parse(
      execFileSync(
        envPython(env),
        ["-I", "-B", join(documentsProject(), "read_document.py"), join(root, name)],
        {
          encoding: "utf8",
        },
      ),
    ).text as string;
  const fixture = (rel: string, name: string) => copyFileSync(join(evals, rel), join(root, name));

  it("docx", () => {
    const [make = "", edit = ""] = blocks("docx");
    run("from PIL import Image; Image.new('RGB', (40, 40), 'red').save('logo.png')");
    run(make);
    expect(read("new.docx")).toContain("# Раздел\n- Пункт списка\nСрок: 30 апреля");
    fixture("edit-01-letter-docx/fixture/letter.docx", "letter.docx");
    expect(Number(run(edit))).toBeGreaterThan(2);
    expect(read("letter.docx")).not.toContain("Вектор");
  });

  it("xlsx", () => {
    const [make = "", edit = ""] = blocks("xlsx");
    run(make);
    expect(read("new.xlsx")).toContain("=SUMIF(Данные!A:A,A2,Данные!B:B)");
    fixture("edit-02-estimate-xlsx/fixture/estimate.xlsx", "estimate.xlsx");
    run(edit);
    const t = read("estimate.xlsx");
    expect(t).toContain("| 6 | Монтаж | 2 | 45000 | =B6*C6");
    expect(t).toMatch(/Смета!\$?D\$?7/);
  });

  it("pptx", () => {
    const [make = "", extra = "", edit = ""] = blocks("pptx");
    run("from PIL import Image; Image.new('RGB', (40, 40), 'red').save('chart.png')");
    run(`${make}\ns = deck.slides.add_slide(deck.slide_layouts[5])\n${extra}\ndeck.save("talk.pptx")`);
    const t = read("new.pptx");
    expect(t).toContain("## Слайд 2: Проблема\n- 18 % заказов опаздывают\n- Потери");
    expect(t).toContain("[Заметки докладчика]\nПодробности для докладчика.");
    expect(read("talk.pptx")).toContain("| Год |");
    run(edit);
  });

  it("pdf", () => {
    const [make = "", pages = ""] = blocks("pdf");
    run(make);
    expect(read("new.pdf")).toContain("Абзац с жирным.");
    copyFileSync(join(root, "new.pdf"), join(root, "a.pdf"));
    run(
      `${make.replace("new.pdf", "b.pdf").replace("story = [", "from reportlab.platypus import PageBreak\nstory = [PageBreak(), PageBreak(), ")}`,
    );
    run(pages);
    expect(read("result.pdf")).toContain("## Страница 3 из 3");
  });
});
