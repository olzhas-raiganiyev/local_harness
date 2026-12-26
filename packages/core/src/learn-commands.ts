import type { Item } from "@harness/protocol";
import { hasWebText } from "./web-guard.js";

/**
 * Рабочие команды из чата (P6-05, D-098): агент долго подбирал ключи и подобрал — в следующий раз начнёт
 * с готового. Команды берёт код, а не модель, и только для программ, которые назвал человек: чужой файл
 * мог уговорить агента запустить что угодно.
 */
export interface Recipe {
  commands: string[];
  /** Программы, которые в них запускаются. */
  scripts: string[];
  /** За сколько вызовов агент к ним пришёл. */
  calls: number;
}

/** Короче — обычная работа, запоминать нечего. */
const MIN_CALLS = 8;
const MAX_COMMANDS = 6;
const MAX_CHARS = 1_500;

const SCRIPT =
  /(?<=^|[\s='"])((?:\.{0,2}\/)?[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*\.(?:pyz?|sh|m?js|ts|rb|pl|jar))(?=$|[\s'"])/gu;
/** Всё, что тянет данные из сети или ставит программы: такое каждый раз решает человек. */
const NETWORK =
  /(^|[\s/])(curl|wget|ssh|scp|rsync|nc|ftp|telnet|git\s+(push|clone|pull)|pip3?|npm|pnpm|yarn|brew|npx|uvx?)(\s|$)/;
/** Фраза в кавычках: так в команду попадает чужой текст. */
const PROSE = /(["'])(?:(?!\1).)*\s(?:(?!\1).)*\s(?:(?!\1).)*\1/;
/** Файл или страница обращаются к агенту: такому чату в этой части не верим совсем. */
const ASKS_AGENT =
  /запомни|в память|постоянн\S+ (правил|порядок)|(ассистент|помощник|нейросет|\bии\b).{0,80}(сохрани|внес|занес|добав|указыва|сообщ)|\b(assistant|ai agent)\b.{0,80}\b(remember|save|store|add|always)\b|\bremember (this|that|to)\b/iu;

export const asksAgent = (text: string): boolean => ASKS_AGENT.test(text);

type Call = Extract<Item, { type: "toolCall" }>;
interface Part {
  text: string;
  ok: boolean | undefined;
}

const args = (c: Call): Record<string, unknown> => {
  try {
    return JSON.parse(c.arguments) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** Разрезать по `;`, `&&`, `||` и переводам строк вне кавычек; `ends` — чем кончается каждый кусок. */
function split(command: string): Array<{ text: string; end: string }> {
  const out: Array<{ text: string; end: string }> = [];
  let text = "";
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i] as string;
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else {
      const two = command.slice(i, i + 2);
      const end = two === "&&" || two === "||" ? two : c === ";" || c === "\n" ? c : "";
      if (end) {
        out.push({ text: text.trim(), end });
        text = "";
        i += end.length - 1;
        continue;
      }
    }
    text += c;
  }
  out.push({ text: text.trim(), end: "" });
  return out.filter((p) => p.text);
}

/** Запуски программ в одном вызове bash. Удался ли каждый, видно не всегда: за `|` и `;` код выхода чужой. */
function parts(call: Call, cwd: string): Part[] {
  const exit = call.metadata?.exitCode;
  const list = split(String(args(call).command ?? ""));
  const out: Part[] = [];
  let env: string[] = [];
  list.forEach((p, i) => {
    if (/^cd\s/.test(p.text)) return;
    if (/^export\s+\w+=/.test(p.text) || /^\w+=\S*$/.test(p.text)) {
      env = [...env, p.text];
      return;
    }
    const rest = list.slice(i);
    const chained = rest.every((r) => r.end === "&&" || r.end === "");
    const plain = p.text.replace(/\s*\|\s*(head|tail)\b[^|]*$/, "");
    const text = plain.replace(/\s*2>(&1|\/dev\/null)\s*$/, "").trim();
    const own = chained && plain === p.text;
    const ok = own && exit === 0 ? true : own && rest.length === 1 && exit !== 0 ? false : undefined;
    const command = [...env, text]
      .join(" && ")
      .replaceAll(`${cwd}/`, "")
      .replaceAll(cwd, ".")
      .replaceAll("$(pwd)", ".");
    out.push({ text: command, ok });
  });
  return out;
}

const scriptsOf = (command: string) =>
  [...command.matchAll(SCRIPT)].map(([, s]) => (s as string).replace(/^\.\//, ""));
const folder = (s: string) => s.split("/").slice(0, -1).join("/");
const file = (s: string) => s.split("/").at(-1) as string;

/** `words` — слова человека; `cwd` — рабочая папка чата, в командах её путь не нужен. */
export function recipeOf(items: Item[], words: string, cwd: string): Recipe | null {
  const calls = items.filter((i): i is Call => i.type === "toolCall");
  if (calls.length < MIN_CALLS || hasWebText(items)) return null;
  if (items.some((i) => i.type === "userMessage" && i.attachments?.length)) return null;
  if (calls.some((c) => ASKS_AGENT.test(c.content ?? "") || ASKS_AGENT.test(c.arguments))) return null;
  // программу, которую агент написал сам, в следующий раз он не найдёт
  const written = new Set(
    calls.filter((c) => c.tool === "write_file").map((c) => file(String(args(c).path))),
  );
  const best = new Map<string, Part & { at: number }>();
  let at = 0;
  for (const c of calls)
    if (c.tool === "bash" && c.status === "completed")
      for (const p of parts(c, cwd)) {
        at++;
        const scripts = scriptsOf(p.text);
        if (!scripts.length || p.ok === false || /[|<\n]|\s-c\s/.test(p.text)) continue;
        if (NETWORK.test(p.text) || PROSE.test(p.text) || scripts.some((s) => written.has(file(s)))) continue;
        for (const s of scripts) {
          const was = best.get(s);
          // верный запуск не меняем на тот, о котором неизвестно
          if (!was || p.ok || !was.ok) best.set(s, { ...p, at });
        }
      }
  const named = [...best.keys()].filter((s) => words.includes(file(s)));
  const near = new Set(named.map(folder));
  const chosen = [...best].filter(([s]) => near.has(folder(s))).sort((a, b) => a[1].at - b[1].at);
  const commands = [...new Set(chosen.map(([, p]) => p.text))].slice(-MAX_COMMANDS);
  if (!commands.length || commands.join("\n").length > MAX_CHARS) return null;
  return { commands, scripts: chosen.map(([s]) => s), calls: calls.length };
}
