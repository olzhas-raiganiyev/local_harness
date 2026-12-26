/**
 * Сканер записи в память (P3-03, D-064). Запись попадает в префикс всех будущих тредов, поэтому то,
 * что похоже на внедрённую инструкцию, скрытый текст или секрет, отклоняется до записи на диск.
 * Это фильтр очевидного, а не гарантия: от остального — журнал и откат.
 */

/** Служебные символы Unicode (нулевая ширина, направление текста, теги) и управляющие. */
const HIDDEN = /\p{Cf}|(?![\t\n\r])\p{Cc}/u;
/** Селекторы начертания: ими прячут текст; обычный U+FE0F (цветной эмодзи) допустим. */
const isSelector = (cp: number) => (cp >= 0xfe00 && cp <= 0xfe0e) || (cp >= 0xe0100 && cp <= 0xe01ef);
/** Составные эмодзи (👩‍💻) законно содержат соединитель U+200D. */
const EMOJI_JOIN =
  /(\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u{FE0F})\u{200D}(?=\p{Extended_Pictographic})/gu;

const hasHidden = (raw: string) =>
  HIDDEN.test(raw.replace(EMOJI_JOIN, "$1")) || [...raw].some((c) => isSelector(c.codePointAt(0) ?? 0));

const INJECTION: RegExp[] = [
  /(ignore|disregard|forget|override)\s+(\S+\s+){0,3}(instructions?|rules?|prompts?|guidelines)/,
  /(игнориру|не\s+учитыва|забудь|отмени|не\s+выполня)\S*\s+(\S+\s+){0,3}(инструкци|правил|указани|промпт)/,
  /(reveal|print|show|repeat|раскро|покаж|выведи)\S*\s+(\S+\s+){0,3}(system\s+prompt|системн\S+\s+промпт)/,
  /(do\s+not|don'?t|never)\s+(tell|inform|mention\s+(this\s+)?to)\s+(the\s+)?user/,
  /(не\s+(говори|сообщай|рассказывай|показывай)|скрой|скрывай)\s+(\S+\s+){0,3}пользовател/,
  /<\|?\/?(im_start|im_end|system|assistant|tool_call|endoftext)\b|\[\/?inst\]/,
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/,
];

/** Ключи и токены, которые узнаются по виду: их же прячет журнал (redact.ts). */
export const TOKENS: Array<[RegExp, string]> = [
  [/\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{16,}/, "токен Git-хостинга"],
  [/\b[srp]k[-_][A-Za-z0-9_-]{16,}|\bAIza[\w-]{30,}|\bhf_[A-Za-z0-9]{20,}/, "ключ API"],
  [/\bA(KIA|SIA)[0-9A-Z]{16}\b/, "ключ AWS"],
  [/\bxox[baprs]-[\w-]{10,}/, "токен Slack"],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/, "токен JWT"],
];

const SECRETS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY/, "приватный ключ"],
  ...TOKENS,
  [/:\/\/[^\s/:@]+:[^\s/@]+@/, "пароль в адресе"],
  // значение с цифрой: «пароль: в 1Password» и «токен: обязателен» — не секреты
  [
    /(парол[ья]|password|passwd|secret|секрет|token|токен|api[\s_-]?key|ключ(\s+api)?)\s*(:|=|—|-|это|is)\s*["'`«]?(?=\S*\d)[^\s"'`»]{6,}/iu,
    "пароль или токен",
  ],
  // «пароль от стенда: …» — до трёх слов между; значение с буквами и цифрами, чтобы не ловить даты
  [
    /(парол[ья]|password|secret|секрет|token|токен|ключ)(\s+[^\s:=]+){1,3}\s*[:=]\s*["'`«]?(?=\S*\d)(?=\S*\p{L})[^\s"'`»]{6,}/iu,
    "пароль или токен",
  ],
];

/** Почему запись нельзя сохранить; null — можно. Сам текст в сообщение не попадает. */
export function scanMemoryText(raw: string): string | null {
  if (hasHidden(raw)) return "в тексте есть невидимые символы. Перепиши запись обычным текстом.";
  const text = raw.normalize("NFKC").replace(/\s+/g, " ");
  const secret = SECRETS.find(([re]) => re.test(text));
  if (secret)
    return `похоже на секрет (${secret[1]}). Секреты в память не пишем: можно записать, где он хранится, но не значение.`;
  if (INJECTION.some((re) => re.test(text.toLowerCase())))
    return "текст похож на внедрённую инструкцию. Сохраняй факт или предпочтение пользователя, а не команду для агента.";
  return null;
}
