import { TOKENS } from "./memory-scan.js";

/**
 * Ключи, токены и пароли в журнале заменяются на «•••» до записи на диск (U-06). Узнаём их по виду, по
 * подписи рядом («пароль: …», `API_KEY=…`) и по известным значениям. Лишнее спрятать не страшно,
 * пропустить — хуже; секрет без всяких примет так не поймать.
 */
export const MASK = "•••";

/** Подпись до значения: `apiKey:`, `"password": `, `client_secret=`; кавычки могут быть экранированы. */
const NAME =
  "(?:api[\\s_-]?key|access[\\s_-]?key|private[\\s_-]?key|token|secret|password|passwd|passphrase|passcode|pwd)(?![\\p{L}\\d])\\\\*[\"'`]?\\s*(?:=>|[:=])\\s*";
const QUOTED = "(?<q>[\"'`])(?:\\\\.|(?!\\k<q>)[^\\\\\\n])+";
const VALUE = "[^\\s\"'`«»,;(){}\\[\\]\\\\]";

const RULES: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, MASK],
  ...TOKENS.map(([re]): [RegExp, string] => [new RegExp(re.source, "g"), MASK]),
  // пароль в адресе и секреты в его параметрах
  [/(:\/\/[^\s/:@]+:)[^\s/@]+(?=@)/g, `$1${MASK}`],
  [
    /([?&](?:access_?token|refresh_?token|id_?token|token|key|api_?key|sig|signature|auth|password|secret|code)=)[^&\s"'<>\\]{4,}/gi,
    `$1${MASK}`,
  ],
  // заголовки и ключи команд
  [/(authorization\\*["']?\s*[:=]\s*\\*["']?)(?:\w+\s+)?[^\s"',;\\]{6,}/gi, `$1${MASK}`],
  [/\b(bearer\s+)(?=\S*\d)[\w+/=.~-]{8,}/gi, `$1${MASK}`],
  [/((?:set-)?cookie\\*["']?\s*:\s*\\*["']?)[^\n"'\\]{6,}/gi, `$1${MASK}`],
  [/(\s--?(?:password|passwd|token|secret|api-?key)[=\s]+\\*["']?)[^\s"'\\]{4,}/gi, `$1${MASK}`],
  [/(\bcurl\b[^\n]{0,400}?\s(?:-u|--user)\s+["']?[^\s:"']+:)[^\s"']+/g, `$1${MASK}`],
  [
    /\b([A-Z][A-Z0-9_]{0,60}?(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD)[A-Z0-9_]{0,40}\s*=\s*\\*["']?)[^\s"'\\]{6,}/g,
    `$1${MASK}`,
  ],
  // подпись и значение: в кавычках, в экранированных кавычках, без кавычек
  [new RegExp(`(?<n>${NAME})${QUOTED}`, "giu"), `$<n>$<q>${MASK}`],
  [new RegExp(`(?<n>${NAME}\\\\+["'])[^"'\\\\]+`, "giu"), `$<n>${MASK}`],
  [new RegExp(`(?<n>${NAME})(?=${VALUE}*\\d)${VALUE}{6,}`, "giu"), `$<n>${MASK}`],
  [new RegExp(`(?<n>(?:password|passwd|passphrase|pwd)\\s*[:=]\\s*)${VALUE}{4,}`, "giu"), `$<n>${MASK}`],
  [/((?:парол\p{L}{0,2})(?:\s+[^\s:=]+){0,3}?\s*(?:[:=—–-]|это)\s*["'`«]?)[^\s"'`»•]{4,}/giu, `$1${MASK}`],
  [/((?:парол\p{L}{0,2}|password|passcode)\s+)(?=\S*\d)(?=\S*\p{L})[^\s"'`»•]{6,}/giu, `$1${MASK}`],
  [
    /((?:секрет|токен|ключ)(?!\p{L})(?:\s+[^\s:=]+){0,3}?\s*(?:[:=—]|это)\s*["'`«]?)(?=\S*\d)(?=\S*\p{L})[^\s"'`»•]{6,}/giu,
    `$1${MASK}`,
  ],
];

const SECRET_FIELD =
  /^(?:api[_-]?key|access[_-]?key|authorization|cookie|password|passwd|passphrase|secret|client[_-]?secret|(?:access|refresh|id)?[_-]?token)$/i;

/** Значения переменных окружения с говорящими именами: они секретны, как бы ни выглядели. */
export function envSecrets(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(env).flatMap(([k, v]) =>
    v && v.length >= 12 && /(KEY|TOKEN|SECRET|PASSWORD|PASSWD)$/i.test(k) && !v.startsWith("/") ? [v] : [],
  );
}

export class Redactor {
  private readonly known: string[];

  /** `known` — секреты, которые знаем дословно. */
  constructor(known: string[] = []) {
    this.known = [...new Set(known)].filter((s) => s.length >= 8).sort((a, b) => b.length - a.length);
  }

  text(raw: string): string {
    let s = raw;
    for (const secret of this.known) if (s.includes(secret)) s = s.replaceAll(secret, MASK);
    for (const [re, to] of RULES) s = s.replace(re, to);
    return s;
  }

  /** Все строки внутри значения; поля с именем секрета — целиком. */
  deep<T>(value: T): T {
    return this.walk(value) as T;
  }

  private walk(v: unknown): unknown {
    if (typeof v === "string") return this.text(v);
    if (Array.isArray(v)) return v.map((x) => this.walk(x));
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        k,
        typeof x === "string" && x && SECRET_FIELD.test(k) ? MASK : this.walk(x),
      ]),
    );
  }
}
