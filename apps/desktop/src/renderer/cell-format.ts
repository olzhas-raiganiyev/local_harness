import type { CellValue } from "@harness/protocol";

/** Значение ячейки так, как его показал бы русский Excel (U-05). Незнакомый формат — как «Общий». */

const DAY = 86_400_000;
const MONTHS = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
];
const OF_MONTH = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];
const DAYS = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
const SHORT_DAYS = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

type Part = { text: string } | { code: string };

export function formatCell(v: CellValue, format = "General", epoch1904 = false): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "ИСТИНА" : "ЛОЖЬ";
  const sections = split(format);
  if (typeof v === "string") {
    const own = sections[3] ?? (sections.length === 1 && format.includes("@") ? format : undefined);
    if (own === undefined) return v;
    return parts(own)
      .map((p) => ("text" in p ? p.text : p.code === "@" ? v : ""))
      .join("");
  }
  // условия вида [<100] не разбираем: первая часть всё равно ближе к задуманному
  const plain = sections.length === 1 || /\[[<>=]/.test(format);
  const at = plain ? 0 : v < 0 ? 1 : v === 0 && sections.length > 2 ? 2 : 0;
  const section = parts(sections[at] ?? "");
  const codes = section.map((p) => ("code" in p ? p.code : "")).join("");
  if (/^general$/i.test(codes) || (!codes && !section.length)) return withText(section, general(v));
  if (/[ymdhs]/i.test(codes)) return date(v, section, epoch1904);
  // у отдельной части для отрицательных минус уже нарисован: скобками или знаком
  const minus = v < 0 && at === 0;
  return number(Math.abs(v), section, minus);
}

/** «Общий»: до 11 значащих цифр, запятая. */
export function general(v: number): string {
  const n = Number(v.toPrecision(11));
  const big = n !== 0 && (Math.abs(n) >= 1e15 || Math.abs(n) < 1e-9);
  return (big ? n.toExponential().replace("e", "E") : String(n)).replace(".", ",");
}

function split(format: string): string[] {
  const out = [""];
  let quoted = false;
  for (let i = 0; i < format.length; i++) {
    const ch = format[i] as string;
    if (ch === '"') quoted = !quoted;
    if (ch === "\\" && !quoted) {
      out[out.length - 1] += ch + (format[++i] ?? "");
    } else if (ch === ";" && !quoted) out.push("");
    else out[out.length - 1] += ch;
  }
  return out;
}

/** Буквы формата отдельно от готового текста: кавычек, `\x`, `[$₸-43F]`, цветов и отступов `_x`. */
function parts(section: string): Part[] {
  const out: Part[] = [];
  const text = (t: string) => out.push({ text: t });
  const re =
    /"([^"]*)"|\\(.)|_(.)|\*.|\[\$([^\]-]*)[^\]]*\]|\[(h+|m+|s+)\]|\[[^\]]*\]|(general|am\/pm|a\/p|E[+-]|y+|m+|d+|h+|s+(?:\.0+)?|[#0?]+|@|[.,%])|([\s\S])/gi;
  for (const m of section.matchAll(re)) {
    const [whole, quoted, escaped, pad, money, long, code, other] = m;
    if (quoted !== undefined) text(quoted);
    else if (escaped !== undefined) text(escaped);
    else if (pad !== undefined) text(pad === "-" || pad === ")" ? "" : " ");
    else if (money !== undefined) text(money);
    else if (long !== undefined) out.push({ code: whole });
    else if (code !== undefined) out.push({ code });
    else if (other !== undefined) text(other);
  }
  return out;
}

const withText = (section: Part[], value: string) =>
  section.length ? section.map((p) => ("text" in p ? p.text : value)).join("") : value;

function number(v: number, section: Part[], minus: boolean): string {
  const isDigit = (p: Part | undefined): p is { code: string } =>
    p !== undefined && "code" in p && /^([#0?]+|[.,])$/.test(p.code);
  const first = section.findIndex((p) => isDigit(p) && /[#0?]/.test(p.code));
  let last = section.findLastIndex(isDigit);
  if (first < 0) return (minus ? "-" : "") + section.map((p) => ("text" in p ? p.text : p.code)).join("");
  // дроби «# ?/?» и текст посреди цифр: телефоны, артикулы
  const inside = (p: Part) => "code" in p && /^([#0?]+|[.,]|E[+-])$/i.test(p.code);
  if (!section.slice(first, last + 1).every(inside)) return general(minus ? -v : v);
  const exponent = section.findIndex((p) => "code" in p && /^E/i.test(p.code));
  const digits = section
    .slice(first, (exponent > first ? exponent : last + 1) as number)
    .map((p) => (p as { code: string }).code)
    .join("");
  if (exponent > first) last = Math.max(last, exponent);
  const [whole = "", fraction = ""] = digits.replace(/,+$/, "").split(".");
  const thousands = /,+$/.exec(digits)?.[0].length ?? 0;
  let n = v / 1000 ** thousands;
  if (section.some((p) => "code" in p && p.code === "%")) n *= 100;
  const min = (fraction.match(/0/g) ?? []).length;
  const max = fraction.replace(/[^0#?]/g, "").length;
  let shown: string;
  if (exponent > first) {
    const [m = "", e = "0"] = n.toExponential(max).split("e");
    shown = `${m.replace(".", ",")}E${e.startsWith("-") ? "-" : "+"}${e.replace(/^[+-]/, "").padStart(2, "0")}`;
  } else {
    shown = Number(n.toPrecision(15)).toLocaleString("ru-RU", {
      minimumIntegerDigits: Math.min(21, Math.max(1, (whole.match(/0/g) ?? []).length)),
      minimumFractionDigits: Math.min(20, min),
      maximumFractionDigits: Math.min(20, max),
      useGrouping: whole.includes(",") ? "always" : false,
    } as Intl.NumberFormatOptions);
    if (!/0/.test(whole) && n < 1 && max > 0 && shown.startsWith("0,")) shown = shown.slice(1);
  }
  const around = (list: Part[]) =>
    list.map((p) => ("text" in p ? p.text : p.code === "%" ? "%" : "")).join("");
  return `${minus && /[1-9]/.test(shown) ? "-" : ""}${around(section.slice(0, first))}${shown}${around(section.slice(last + 1))}`;
}

function date(serial: number, section: Part[], epoch1904: boolean): string {
  // до 1 марта 1900 Excel считает несуществующий день; Unix-время — с 1970
  const days = epoch1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial;
  const ms = Math.round((days - 25_569) * DAY);
  const d = new Date(ms);
  if (serial < 0 || Number.isNaN(d.getTime())) return general(serial);
  const codes = section.map((p) => ("code" in p ? p.code.toLowerCase() : ""));
  const half = codes.some((c) => c === "am/pm" || c === "a/p");
  const withDay = codes.some((c) => /^d{1,2}$/.test(c));
  const two = (n: number, code: string) => String(n).padStart(Math.min(code.length, 2), "0");
  /** «m» — минуты, если рядом часы или секунды. */
  const minutes = (i: number) => {
    const before = codes.slice(0, i).findLast((c) => /^\[?[ymdhs]/.test(c));
    const after = codes.slice(i + 1).find((c) => /^\[?[ymdhs]/.test(c));
    return /^\[?h/.test(before ?? "") || /^\[?s/.test(after ?? "");
  };
  const total = Math.round(serial * 86_400);
  return section
    .map((p, i) => {
      if ("text" in p) return p.text;
      const c = codes[i] as string;
      if (/^\[h/.test(c)) return two(Math.floor(total / 3600), c.slice(1, -1));
      if (/^\[m/.test(c)) return two(Math.floor(total / 60), c.slice(1, -1));
      if (/^\[s/.test(c)) return String(total);
      if (c[0] === "y")
        return c.length > 2 ? String(d.getUTCFullYear()) : String(d.getUTCFullYear()).slice(-2);
      if (c[0] === "d")
        return c.length > 3
          ? (DAYS[d.getUTCDay()] as string)
          : c.length === 3
            ? (SHORT_DAYS[d.getUTCDay()] as string)
            : two(d.getUTCDate(), c);
      if (c[0] === "h") return two(half ? d.getUTCHours() % 12 || 12 : d.getUTCHours(), c);
      if (c[0] === "s") {
        const tail = /\.(0+)$/.exec(c)?.[1]?.length ?? 0;
        const s = two(d.getUTCSeconds(), c.replace(/\..*/, ""));
        return tail ? `${s},${String(d.getUTCMilliseconds()).padStart(3, "0").slice(0, tail)}` : s;
      }
      if (c[0] === "m") {
        if (minutes(i)) return two(d.getUTCMinutes(), c);
        const m = d.getUTCMonth();
        if (c.length > 3) return (withDay ? OF_MONTH : MONTHS)[m] as string;
        return c.length === 3 ? (MONTHS[m] as string).slice(0, 3) : two(m + 1, c);
      }
      if (c === "am/pm" || c === "a/p") return d.getUTCHours() < 12 ? "AM" : "PM";
      return c === "." || c === "," ? c : "";
    })
    .join("");
}
