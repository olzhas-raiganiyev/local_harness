import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Snapshots } from "./snapshots.js";

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Полное состояние папки: путь → тип, права, содержимое (байты base64) — кроме .git. */
function state(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      if (name === ".git") continue;
      const p = join(d, name);
      const rel = p.slice(root.length + 1);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out[rel] = `link:${readlinkSync(p)}`;
      else if (st.isDirectory()) walk(p);
      else out[rel] = `file:${(st.mode & 0o777).toString(8)}:${readFileSync(p).toString("base64")}`;
    }
  };
  walk(root);
  return out;
}

const put = (root: string, rel: string, data: string | Buffer) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), data);
};

function fixture(ws: string): void {
  put(ws, "README.md", "# проект\n");
  put(ws, "src/main.py", "print('привет')\r\n"); // CRLF должен сохраниться байт-в-байт
  put(ws, "src/lib/util.py", "def f():\n    return 1\n");
  put(ws, "assets/logo.bin", Buffer.from([0, 255, 1, 254, 0, 0, 7, 10, 13]));
  put(ws, "run.sh", "#!/bin/sh\necho ok\n");
  chmodSync(join(ws, "run.sh"), 0o755);
  symlinkSync("README.md", join(ws, "LINK.md"));
  put(ws, ".gitignore", "node_modules/\n*.log\n");
  put(ws, "node_modules/big/index.js", "// игнорируется снимком\n");
  // пользовательский .git не должен меняться ни снимком, ни откатом
  put(ws, ".git/HEAD", "ref: refs/heads/main\n");
}

describe("теневые снимки (P2-05, D-051)", () => {
  it("K2: откат байт-в-байт — правка, удаление, новый файл, бинарный, права, симлинк, папки", async () => {
    const ws = tmp("harness-snap-ws-");
    const snaps = new Snapshots({ dir: tmp("harness-snap-dir-") });
    fixture(ws);
    const before = state(ws);
    const tree = await snaps.take(ws);
    expect(await snaps.take(ws)).toBe(tree); // то же содержимое — тот же хэш

    // агент «наломал»
    put(ws, "README.md", "сломано\n");
    unlinkSync(join(ws, "src/lib/util.py"));
    put(ws, "assets/logo.bin", Buffer.from([9, 9, 9]));
    put(ws, "new/deep/file.txt", "новый\n");
    chmodSync(join(ws, "run.sh"), 0o644);
    unlinkSync(join(ws, "LINK.md"));
    symlinkSync("src/main.py", join(ws, "LINK.md"));
    put(ws, "debug.log", "игнорируемый лог\n");
    rmSync(join(ws, "src/main.py"));
    mkdirSync(join(ws, "src/main.py")); // файл стал папкой
    put(ws, "src/main.py/inner.txt", "x");

    const backup = await snaps.restore(ws, tree);
    const after = state(ws);
    // игнорируемое — не трогается (ни удаляется, ни восстанавливается)
    expect(after["debug.log"]).toBeDefined();
    delete after["debug.log"];
    expect(after).toEqual(before);
    expect(existsSync(join(ws, "new"))).toBe(false); // пустые папки убраны
    expect(readFileSync(join(ws, ".git/HEAD"), "utf8")).toBe("ref: refs/heads/main\n");
    expect(await snaps.pending(ws)).toBeNull();

    // откат отката: резервный снимок возвращает «сломанное» состояние
    await snaps.restore(ws, backup);
    expect(readFileSync(join(ws, "README.md"), "utf8")).toBe("сломано\n");
    expect(existsSync(join(ws, "new/deep/file.txt"))).toBe(true);
  });

  it("снимки разных папок не смешиваются; несуществующий снимок — ошибка", async () => {
    const dir = tmp("harness-snap-dir-");
    const snaps = new Snapshots({ dir });
    const a = tmp("harness-snap-a-");
    const b = tmp("harness-snap-b-");
    put(a, "a.txt", "A");
    put(b, "b.txt", "B");
    const ta = await snaps.take(a);
    await snaps.take(b);
    expect(await snaps.files(a, ta)).toEqual(["a.txt"]);
    await expect(snaps.restore(a, "0".repeat(40))).rejects.toThrow(/не найден/);
  });

  it("kill -9 посреди отката: папка докатывается до цели при следующей операции", async () => {
    const ws = tmp("harness-snap-ws-");
    const dir = tmp("harness-snap-dir-");
    const snaps = new Snapshots({ dir });
    fixture(ws);
    const target = await snaps.take(ws);
    const want = state(ws);
    for (let i = 0; i < 6; i++) put(ws, `extra/${i}.txt`, `${i}`);
    put(ws, "README.md", "сломано\n");

    // дочерний процесс начинает откат и убивает себя SIGKILL после второго файла
    const mod = fileURLToPath(new URL("../dist/snapshots.js", import.meta.url));
    const script = `
      import { Snapshots } from ${JSON.stringify(mod)};
      let n = 0;
      const s = new Snapshots({ dir: ${JSON.stringify(dir)}, onRestoreFile: () => { if (++n === 2) process.kill(process.pid, "SIGKILL"); } });
      await s.restore(${JSON.stringify(ws)}, ${JSON.stringify(target)});
    `;
    const signal = await new Promise<NodeJS.Signals | null>((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
      child.on("exit", (_code, sig) => resolve(sig));
    });
    expect(signal).toBe("SIGKILL");
    // откат оборван: маркер на месте, папка в промежуточном состоянии
    expect(await snaps.pending(ws)).toMatchObject({ target });
    expect(state(ws)).not.toEqual(want);

    // новый процесс (новый объект): любая операция сначала докатывает откат
    const again = new Snapshots({ dir });
    expect(await again.recover(ws)).toBe(true);
    const after = state(ws);
    expect(after).toEqual(want);
    expect(await again.pending(ws)).toBeNull();
  });
});
