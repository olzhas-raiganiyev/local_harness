import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createToolHost, type ToolHostOptions } from "../host.js";
import type { ToolOutcome } from "../types.js";

export interface Ws {
  dir: string;
  file(rel: string, content: string): string;
  run(name: string, args: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<ToolOutcome>;
  output: string[];
  cleanup(): void;
}

/** Временная рабочая папка + хост инструментов, как его вызывает ядро. */
export function makeWs(hostOpts: ToolHostOptions = {}): Ws {
  const dir = mkdtempSync(join(tmpdir(), "harness-tools-"));
  const host = createToolHost(hostOpts);
  const output: string[] = [];
  return {
    dir,
    output,
    file(rel, content) {
      const p = join(dir, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, content);
      return p;
    },
    run(name, args, opts = {}) {
      return host.execute(
        { callId: "c1", name, args },
        {
          threadId: "thr",
          turnId: "turn",
          cwd: dir,
          signal: opts.signal ?? new AbortController().signal,
          onOutput: (s) => output.push(s),
        },
      );
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
