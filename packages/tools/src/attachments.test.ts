import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
import { findFfmpeg } from "./audio.js";
import { documentsProject, envPython } from "./documents.js";
import { noSandbox } from "./sandbox.js";

const env = join(documentsProject(), ".venv");
const ffmpeg = findFfmpeg() ?? "";

/** Вложения лежат вне рабочей папки (P4-07): читают все инструменты, менять не может ни один. */
describe.skipIf(process.platform !== "darwin")("копии вложений в песочнице", () => {
  let home: Ws;
  let ws: Ws;
  let file: string;
  beforeEach(() => {
    home = makeWs({ sandbox: noSandbox });
    const dir = join(home.dir, "attachments");
    mkdirSync(join(dir, "att_0123456789ab"), { recursive: true });
    file = join(dir, "att_0123456789ab", "заметка.txt");
    writeFileSync(file, "код 4096\n");
    writeFileSync(join(home.dir, "secret.txt"), "чужое");
    ws = makeWs({
      attachmentDir: dir,
      documentsEnv: env,
      imageDir: join(home.dir, "i"),
      transcriptDir: join(home.dir, "t"),
      soffice: null,
    });
  });
  afterEach(() => {
    ws.cleanup();
    home.cleanup();
  });

  it("read_file и cp работают, запись и соседние файлы закрыты", async () => {
    expect((await ws.run("read_file", { path: file })).content).toContain("код 4096");
    const cp = await ws.run("bash", { command: `cp '${file}' copy.txt && echo ещё >> copy.txt` });
    expect(cp.content).toContain("exit=0");
    expect(readFileSync(join(ws.dir, "copy.txt"), "utf8")).toBe("код 4096\nещё\n");
    expect((await ws.run("bash", { command: `echo x > '${file}'` })).content).not.toContain("exit=0");
    expect(await ws.run("write_file", { path: file, content: "x" })).toMatchObject({ isError: true });
    expect(readFileSync(file, "utf8")).toBe("код 4096\n");
    const secret = join(home.dir, "secret.txt");
    expect((await ws.run("bash", { command: `cat '${secret}'` })).content).not.toContain("чужое");
    expect(await ws.run("read_file", { path: secret })).toMatchObject({ isError: true });
  }, 30_000);

  it.skipIf(!existsSync(envPython(env)))(
    "документ: текст и страницы картинками",
    async () => {
      const pdf = join(file, "..", "a.pdf");
      execFileSync(envPython(env), [
        "-I",
        "-c",
        "import sys\nfrom reportlab.pdfgen.canvas import Canvas\nc=Canvas(sys.argv[1]);c.drawString(72,700,'Invoice 77');c.save()",
        pdf,
      ]);
      expect((await ws.run("read_file", { path: pdf })).content).toContain("Invoice 77");
      expect((await ws.run("read_file", { path: pdf, view: true })).images).toHaveLength(1);
    },
    60_000,
  );

  it.skipIf(!ffmpeg || !existsSync(envPython(env)))(
    "видео",
    async () => {
      const mp4 = join(file, "..", "v.mp4");
      execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=red:d=1:s=320x180", mp4]);
      expect((await ws.run("read_file", { path: mp4 })).images).toHaveLength(1);
    },
    60_000,
  );
});
