import type { DurableEvent, Item, ItemDelta } from "@harness/protocol";
import type { Io } from "./config.js";

type ToolCall = Extract<Item, { type: "toolCall" }>;

const c = (tty: boolean, code: string, s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);

function shortArgs(call: ToolCall): string {
  try {
    const a = JSON.parse(call.arguments) as Record<string, unknown>;
    const main =
      a.command ?? a.path ?? a.pattern ?? (Array.isArray(a.todos) ? `${a.todos.length} шагов` : undefined);
    const s = typeof main === "string" ? main : JSON.stringify(a);
    return s.length > 100 ? `${s.slice(0, 100)}…` : s;
  } catch {
    return call.arguments.slice(0, 100);
  }
}

/**
 * Вывод хода в терминал: текст агента — в stdout (можно перенаправить в файл),
 * вызовы инструментов, рассуждения и служебное — в stderr.
 */
export class TerminalRenderer {
  private readonly io: Io;
  private readonly turnId: () => string | undefined;
  private midLine = false;
  private reasoning = false;

  constructor(io: Io, turnId: () => string | undefined) {
    this.io = io;
    this.turnId = turnId;
  }

  delta(d: ItemDelta): void {
    if (d.turnId !== this.turnId()) return;
    if (d.kind === "text") {
      this.endReasoning();
      this.io.out(d.text);
      this.midLine = !d.text.endsWith("\n");
    } else if (d.kind === "reasoning") {
      if (!this.reasoning) {
        this.breakLine();
        this.io.err(c(this.io.tty, "2", "💭 "));
        this.reasoning = true;
      }
      this.io.err(c(this.io.tty, "2", d.text));
    }
  }

  event(e: DurableEvent): void {
    if (e.type === "item/started" && e.item.type === "toolCall" && e.item.turnId === this.turnId()) {
      this.endReasoning();
      this.breakLine();
      this.io.err(`${c(this.io.tty, "36", "▸")} ${e.item.tool} ${c(this.io.tty, "2", shortArgs(e.item))}\n`);
    } else if (e.type === "item/completed" && e.item.type === "toolCall" && e.item.turnId === this.turnId()) {
      const first = (e.item.content ?? "").split("\n")[0]?.slice(0, 120) ?? "";
      const ok = e.item.status === "completed";
      this.io.err(
        `  ${ok ? c(this.io.tty, "32", "✓") : c(this.io.tty, "31", "✗")} ${c(this.io.tty, "2", first)}\n`,
      );
      const lost = e.item.metadata?.lost as { count?: number; files?: { path: string }[] } | undefined;
      if (lost?.count) {
        const names = (lost.files ?? []).slice(0, 5).map((f) => JSON.stringify(f.path));
        const more = lost.count > names.length ? ` и ещё ${lost.count - names.length}` : "";
        this.io.err(
          `  ${c(this.io.tty, "31", `⚠ пропали файлы (${lost.count}):`)} ${names.join(", ")}${more}\n`,
        );
      }
    } else if (
      e.type === "item/completed" &&
      e.item.type === "fileChange" &&
      e.item.turnId === this.turnId()
    ) {
      this.io.err(`  ${c(this.io.tty, "33", "±")} ${e.item.kind} ${e.item.path}\n`);
    }
  }

  finish(): void {
    this.endReasoning();
    this.breakLine();
  }

  private endReasoning(): void {
    if (this.reasoning) {
      this.io.err("\n");
      this.reasoning = false;
    }
  }

  private breakLine(): void {
    if (this.midLine) {
      this.io.out("\n");
      this.midLine = false;
    }
  }
}
