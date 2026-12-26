/**
 * Слова человека для разбора чатов (P6-05, D-098). Запись в память идёт без карточки, поэтому чужое
 * «запомни» должен остановить код: модель видит только то, что человек написал сам, а каждую её запись
 * мы ещё раз сверяем с этими словами.
 */

/** Длиннее человек сам не пишет: дальше почти всегда вставка. */
const MAX_WORDS = 4_000;
const PASTE_CHARS = 2_000;
const PASTE_LINES = 10;
export const CUT = "[вставленный текст убран]";

/** «Ответь на это письмо:», после такой строки идёт чужой текст. */
const INTRO =
  /(письм|текст|сообщени|отзыв|договор|стать|переписк|инструкци|цитат|вот что|letter|e-?mail|message|article).{0,80}:\s*$/i;
const GREETING = /^\s*(добрый (день|вечер|утро)|доброе утро|здравствуй|уважаем|dear |hello[ ,!]|hi[ ,!])/i;
const SIGNATURE = /^\s*(с уважением|best regards|kind regards|sincerely)/im;

export const SECRET = "[пароль убран]";
const SECRET_WORD =
  /(парол\p{L}*|пин-?код\p{L}*|код\p{L}* доступа|токен\p{L}*|(?:ключ\p{L}* (?:api|апи|доступа)|(?:секретн|приватн)\p{L}* ключ\p{L}*)|password|passwd|passphrase|token|secret|(?:api|access)[ _-]?key)/iu;
/** Длинная смесь букв и цифр: ключи сервисов узнаются и без слова «ключ». */
const LONG_KEY = /(?<![\w/.-])(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[A-Za-z][\w-]{19,}(?![\w/.-])/g;
/** Даты, адреса, пути и имена файлов рядом со словом «пароль» — не пароли. */
const PLAIN = /^\d{4}-\d{2}(-\d{2})?$|^[\d.:]+$|^\w+:\/\/|\/|^[\w-]+\.\w{2,4}$/;

/** Пароли и ключи в память не попадают никогда: разбор их даже не видит. */
function withoutSecrets(text: string): string {
  return text
    .split(/(\n|(?<=[.!?;])\s+)/)
    .map((part) => {
      const m = SECRET_WORD.exec(part);
      if (!m) return part;
      const at = m.index + m[0].length;
      const after = part
        .slice(at)
        // сразу после слова «пароль» секретом бывает что угодно, дальше — то, что на него похоже
        .replace(
          /^(\s*(?:[:=—–-]\s*)?["'«`]?)([^\s"'«»`,;\p{Script=Cyrillic}]{3,})/u,
          (all, gap, w: string) => (PLAIN.test(w) && !/^\d+$/.test(w) ? all : `${gap}${SECRET}`),
        )
        .replace(/[^\s"'«»`,;()\p{Script=Cyrillic}[\]]{4,}/gu, (w) =>
          !PLAIN.test(w) && /\d|[a-z][A-Z]|[!@#$%^&*+=]/.test(w) ? SECRET : w,
        );
      return part.slice(0, at) + after;
    })
    .join("")
    .replace(LONG_KEY, SECRET);
}

/** Что человек написал сам: без цитат, блоков кода, вставленных писем и простыней текста. */
export function ownWords(text: string): string {
  let cut = false;
  const drop = () => {
    cut = true;
    return "\n";
  };
  const clean = text
    .replace(/\r\n?/g, "\n")
    .replace(/```[\s\S]*?(```|$)/g, drop)
    .replace(/^[ \t]*>.*$/gm, drop)
    .replace(/«[^»]{200,}»|“[^”]{200,}”|"[^"\n]{200,}"/g, drop);
  const lines: string[] = [];
  for (const line of clean.split("\n")) {
    const said = lines.some((l) => l.trim());
    if (said && (INTRO.test(lines.findLast((l) => l.trim()) ?? "") || GREETING.test(line)) && line.trim()) {
      cut = true;
      break;
    }
    lines.push(line);
  }
  let own = lines.join("\n").trim();
  // письмо вставили без единого своего слова
  if (GREETING.test(own) && SIGNATURE.test(own)) own = "";
  if (own.length > PASTE_CHARS && own.split("\n").filter((l) => l.trim()).length >= PASTE_LINES) {
    own = own.split(/\n\s*\n/)[0]?.slice(0, PASTE_CHARS) ?? "";
    cut = true;
  }
  if (own.length > MAX_WORDS) {
    own = own.slice(0, MAX_WORDS);
    cut = true;
  }
  own = withoutSecrets(own.replace(/\n{3,}/g, "\n\n").trim());
  return cut && own ? `${own}\n${CUT}` : own;
}

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replaceAll("ё", "е");
const NUMBER = /\d+(?:[ \u00a0]\d{3}(?!\d))*(?:[.,:]\d+)*/g;
const LATIN = /[\p{L}\p{N}_./:@~<>-]*[a-z][\p{L}\p{N}_./:@~<>-]*/gu;

/** Числа словами: «пяти предложений» модель запишет цифрой. */
const SPELLED: Record<string, RegExp> = {
  1: /(^|[^а-я])(один|одн[аоиуе])/,
  2: /(^|[^а-я])(два|две|дву|двое|двои|пар[аыу])/,
  3: /(^|[^а-я])(три|трех|трем|трое|трои)/,
  4: /(^|[^а-я])(четыр|четвер)/,
  5: /(^|[^а-я])(пять|пяти|пятер)/,
  6: /(^|[^а-я])(шесть|шести|шестер)/,
  7: /(^|[^а-я])(семь|семи|семер)/,
  8: /(^|[^а-я])(восемь|восьм)/,
  9: /(^|[^а-я])девят/,
  10: /(^|[^а-я])десят/,
};

/** «20 000», «20.000» и «20000», «08:00» и «8» — одно и то же. */
function numbersIn(text: string): string[] {
  return [...text.matchAll(NUMBER)].flatMap(([m]) => {
    const n = m.replace(/[ \u00a0]/g, "");
    if (/^\d{1,2}(:\d{2})+$/.test(n)) return [n.replace(/:00$/, "").replace(/^0(?=\d)/, "")];
    if (/^\d{1,3}(\.\d{3})+$/.test(n)) return [n.replaceAll(".", "")];
    return [n.replace(/^0+(?=\d)/, "").replaceAll(",", ".")];
  });
}

const wordsOf = (text: string) => text.match(/\p{Script=Cyrillic}+/gu) ?? [];

/** Одно слово в разных формах: «Караганде» и «Караганда». */
function sameWord(a: string, b: string): boolean {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n >= Math.max(3, Math.min(a.length, b.length) - 3);
}

const ADJ = "(?:ий|ый|ой|ого|его|ому|ему|им|ым|ом|ем|ая|яя|ую|юю|ое|ее|ие|ые|их|ых|ими|ыми)";
const CASE_END = new RegExp(
  `^(?:|[аеиоуыюяйь]|[еоую]й|[еоя]м|[ая]ми|[ая]х|ии|ию|ия|ие|ией|ью|${ADJ}|[аеио]?н?ск${ADJ})$`,
);

/**
 * Одно имя в разных падежах: «Ринат» и «Ринату», но не «Жанар» и «Жанна» (BUG-058). У имени меняется
 * только окончание, поэтому похожего начала мало.
 */
export function sameName(a: string, b: string): boolean {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  if (n < 2) return false;
  const [x, y] = [a.slice(n), b.slice(n)];
  if (CASE_END.test(x) && CASE_END.test(y)) return true;
  // «Павел» и «Павлу», «Полдень» и «Полдне»: гласная выпадает
  const drops = (full: string, short: string) =>
    /^[ео][б-джзк-нп-тф-щ]/.test(full) &&
    short[0] === full[1] &&
    CASE_END.test(full.slice(2)) &&
    CASE_END.test(short.slice(1));
  return drops(x, y) || drops(y, x);
}

/** Имена из текста: слова с большой буквы не в начале предложения. */
const NAME = /(?<=[\p{L}\p{N},–—-]\s+[«"]?)\p{Lu}\p{Script=Cyrillic}{2,}/gu;

/** Слова-связки: сами по себе ничего не сообщают, модель вставляет их ради гладкой фразы. */
const FILLER =
  /^(человек|пользовател|зов[уё]т|наход[ия]т|работа[ею]т|использу[ею]т|называ[ею]т|хран[ия]т|запуска[ею]т|команд(а|ы|ой|е)$|леж[иа]т)/;

/** Доля слов `text`, которые есть в `source`; коротких, служебных и слов из `known` не считаем. */
function share(text: string, source: string, known = ""): number {
  const all = wordsOf(norm(source));
  const skip = wordsOf(norm(known));
  const mine = [...new Set(wordsOf(norm(text)).filter((w) => w.length >= 4))].filter(
    (w) => all.some((s) => sameWord(w, s)) || (!FILLER.test(w) && !skip.some((s) => sameWord(w, s))),
  );
  return mine.length ? mine.filter((w) => all.some((s) => sameWord(w, s))).length / mine.length : 1;
}

/** О каком сообщении запись: модель путает номера, слова — нет. */
export const closest = (text: string, messages: string[], hint: number): number =>
  messages.reduce((best, m, i) => {
    const mine = share(text, m);
    const was = share(text, messages[best] ?? "");
    return mine > was || (mine === was && i === hint) ? i : best;
  }, 0);

/** Меньше половины слов от человека — это уже не его мысль. */
const OWN_SHARE = 0.5;

/** Общие слова, которые человек мог и не назвать: «Стенд — 10.20.0.14» станет «IP стенда». */
const GENERIC = new Set(["ip", "url", "id", "api"]);

/**
 * Чего из записи человек не говорил; null — всё из его слов. `context` — откуда ещё можно взять
 * имена: прежние записи памяти и папка чата. Новых сведений оттуда запись не получит.
 */
export function notSaid(text: string, source: string, context = ""): string | null {
  const said = norm(source);
  // модель иногда сбивается на чужой язык посреди слова
  const odd =
    /[^\P{L}\p{Script=Latin}\p{Script=Cyrillic}]+|\p{Script=Latin}\p{Script=Cyrillic}{3,}|\p{Script=Cyrillic}{3,}\p{Script=Latin}/u.exec(
      text,
    )?.[0];
  if (odd && !source.includes(odd)) return odd;
  const near = `${said}\n${norm(context)}`;
  const tidy = (w: string) => w.replace(/^[<.:/-]+(?=[\p{L}\p{N}])|[.,:>)-]+$/gu, "");
  const latin = [...said.matchAll(LATIN)].map(([m]) => tidy(m));
  for (const [m] of norm(text).matchAll(LATIN)) {
    const w = tidy(m);
    if (!w || near.includes(w) || latin.some((s) => s.length >= 5 && w.startsWith(s))) continue;
    // «zip-файлы»: латиница в слове есть, а склеил его уже не человек
    const parts = w.split(/[\p{Script=Cyrillic}-]+/u).filter(Boolean);
    if (!parts.every((p) => near.includes(p) || GENERIC.has(p))) return w;
  }
  const numbers = new Set(numbersIn(said));
  // числа внутри адресов и имён файлов уже проверены вместе с ними
  for (const n of numbersIn(norm(text).replace(LATIN, " ")))
    if (!numbers.has(n) && !SPELLED[n]?.test(said) && !said.includes(n)) return n;
  const all = wordsOf(near);
  const proper = [...text.matchAll(NAME)];
  const names = [...proper, ...text.matchAll(/(?<=[«"])\p{Script=Cyrillic}{3,}/gu)];
  for (const [name] of names)
    if (!all.some((s) => sameWord(norm(name), s) || sameName(norm(name), s))) return name;
  for (const [name] of proper) if (!all.some((s) => sameName(norm(name), s))) return name;
  // первое слово записи всегда с большой буквы: имя это или нет, видно по словам человека
  const first = /^[«"]?(\p{Lu}\p{Script=Cyrillic}{2,})/u.exec(text)?.[1];
  if (first && !all.some((s) => sameName(norm(first), s)))
    for (const [name] of `${source}\n${context}`.matchAll(NAME))
      if (sameWord(norm(first), norm(name))) return first;
  if (share(text, source, context) >= OWN_SHARE) return null;
  // «Нас четверо» → «Семья из четырёх человек»: одно новое слово при его же числе или имени
  const added = wordsOf(norm(text)).filter(
    (w) => w.length >= 4 && !FILLER.test(w) && !isNumeral(w) && !all.some((s) => sameWord(w, s)),
  );
  const anchored =
    names.length > 0 || numbersIn(norm(text)).length > 0 || wordsOf(norm(text)).some(isNumeral);
  return added.length <= 1 && anchored ? null : "больше половины слов";
}

const isNumeral = (w: string) => Object.values(SPELLED).some((re) => re.test(w));

/** Слова, после которых сказанное — правило, а не просьба на один раз. */
const LASTING =
  /(?<!\p{L})(всегда|всюду|везде|никогда|обычно|кажд\p{L}+|постоянно|впредь|у (нас|меня))(?!\p{L})/iu;
const ONCE =
  /(?<!\p{L})(сейчас|сегодня|завтра|послезавтра|на (этой|следующей|той) неделе|в этот раз|на этот раз|один раз|разово|пока что|временно|только (здесь|тут|для)|(для|в|к) (одно|эт)\p{L}+ \p{L}+)(?!\p{L})/iu;
/** Срок в самой записи: «на этой неделе гости» через неделю уже неверно (BUG-060). */
const PERIOD =
  /(?<!\p{L})(сегодня|завтра|послезавтра|(на|до конца) (этой|следующей|той) недел\p{L}+|в этом месяце|(в|на) этот раз|один раз|разово|временно)(?!\p{L})/iu;
/** Имя файла без папки: чаще всего это файл самой задачи. */
const BARE_FILE =
  /(?:^|[\s«"(])([\p{L}\p{N}_-]+\.(?:csv|tsv|md|txt|json|xlsx?|docx?|pptx?|pdf|png|jpe?g))(?=$|[\s,.;:)»"])/iu;

/** Верно только для этой задачи: так сказал сам человек или запись говорит лишь о её файле. */
export function onlyNow(text: string, source: string): boolean {
  if (PERIOD.test(text) && !repeating(text)) return true;
  const sentences = source.split(/(?<=[.!?;])\s+|\n+/);
  const best = sentences.reduce((a, b) => (share(text, b) > share(text, a) ? b : a), sentences[0] ?? "");
  const file = BARE_FILE.exec(text)?.[1];
  if (file) return !sentences.some((s) => s.includes(file) && LASTING.test(s));
  return ONCE.test(best) && !LASTING.test(best);
}

/** Есть ли в `was` сведения, которых не осталось в `now`: число, имя, адрес или заметная часть слов. */
export function loses(was: string, now: string): boolean {
  return notSaid(was, now) !== null || share(was, now) < 0.8;
}

/** Запись о том, что повторяется: «в месяц», «по средам», «всегда». На один раз такое не бывает. */
export const repeating = (entry: string): boolean =>
  /(?<!\p{L})(всегда|никогда|обычно|постоянно|кажд\p{L}+|(в|за) (день|сутки|неделю|месяц|квартал|год)|по (понедельник|вторник|сред|четверг|пятниц|суббот|воскресень|будн|выходн|утр|вечер)\p{L}*|еже(дневн|недельн|месячн|годн)\p{L}*)(?!\p{L})/iu.test(
    entry,
  );

/** Человек сам попросил это запомнить: разовым такое не считаем. */
export const asked = (words: string): boolean =>
  /(?<!\p{L})(запомн\p{L}+|на будущее|впредь|имей в виду|учти|учитывай|(сохрани|запиши|добавь)\p{L}* (это )?(себе|в память))(?!\p{L})/iu.test(
    words,
  );

/** Слова о перемене: без них сказанное позже прежнюю запись не отменяет. */
const CHANGE =
  /(?<!\p{L})(теперь|уже (не|на|в|с)|больше не|вместо|раньше|стал[аио]?|нов(ый|ая|ое|ые|ого|ой|ому|ым|ых)|(переех|перенес|перенёс|перешл|перешёл|помен|смен|измен|повы[сш]|пониз|подн)\p{L}+|с (этого|следующего) \p{L}+)(?!\p{L})/iu;

/** Предложения, где человек говорит о перемене в том, о чём запись. */
export const changesIn = (message: string, entry: string): string[] =>
  message
    .split(/(?<=[.!?;])\s+|\n+/)
    .filter((s) => s.length <= 300 && CHANGE.test(s) && !onlyNow(entry, s) && common(s, entry) >= 1);

/** Сколько заметных слов у них общих. */
const common = (text: string, entry: string): number => {
  const all = wordsOf(norm(entry));
  return new Set(
    wordsOf(norm(text)).filter((w) => w.length >= 4 && !FILLER.test(w) && all.some((s) => sameWord(w, s))),
  ).size;
};

/** Порт меняется на порт, путь на путь, имя на имя, и ни одно число из прежнего куска не пропадает. */
function sameKind(was: string, now: string): boolean {
  const kind = (s: string) =>
    /^\S*\/\S+$/.test(s) ? "path" : /\S@\S/.test(s) ? "mail" : /^[\d\s.:,%]+$/.test(s) ? "number" : "text";
  const [a, b] = [kind(was), kind(now)];
  return (
    (a === b || (a !== "path" && a !== "mail" && b === "text" && /\d/.test(now))) &&
    numbersIn(was).length <= numbersIn(now).length &&
    (/[a-z]/i.test(was) ? /[a-z]/i.test(now) : true)
  );
}

/** О том же ли месте записи говорит человек: рядом со значением стоят те же слова — «стенд», «склад на». */
function samePlace(entry: string, was: string, source: string): boolean {
  const [left = "", right = ""] = entry.split(was);
  const words = (s: string) => wordsOf(norm(s)).filter((w) => w.length >= 4);
  const near = words(left).length ? words(left).slice(-2) : words(right).slice(0, 2);
  const all = wordsOf(norm(source));
  return near.some((w) => all.some((s) => sameWord(w, s)));
}

/**
 * Запись, где устаревший кусок `was` заменён на `now`; null — так править нельзя. Запись целиком не
 * меняем: тогда это уже другая мысль, а не новое значение прежней.
 */
export function swapped(entry: string, was: string, now: string, source: string): string | null {
  const old = was.trim();
  const next = now.trim();
  if (!old || !next || entry.split(old).length !== 2) return null;
  const rest = entry.replace(old, " ");
  if (!wordsOf(norm(rest)).some((w) => w.length >= 4) || notSaid(next, source)) return null;
  if (!sameKind(old, next) || !samePlace(entry, old, source)) return null;
  // «порт» уже стоит в записи перед числом, а в новом значении он повторён
  const text = entry.replace(old, () => next).replace(/(?<!\p{L})(\p{L}{3,})\s+\1(?!\p{L})/giu, "$1");
  return covered(text, entry) ? null : text;
}

/** Похоже, что запись и новое — об одном и том же: стоит спросить, не заменяет ли одно другое. */
export const related = (text: string, entry: string): boolean => {
  const all = wordsOf(norm(entry));
  const common = [...new Set(wordsOf(norm(text)).filter((w) => w.length >= 4))].filter((w) =>
    all.some((s) => sameWord(w, s)),
  );
  return common.length >= 2 && Math.max(share(text, entry), share(entry, text)) >= 0.5;
};

/**
 * Насколько новое сообщение похоже на прежнюю работу: 0 — не похоже. `about` — как её описал человек,
 * `text` — весь навык: программа, которую зовут по имени, говорит сама за себя.
 */
export function sameWork(message: string, about: string, text: string): number {
  const scripts = message.match(/[\p{L}\p{N}_-]+\.(?:pyz?|sh|m?js|ts|rb|pl|jar)(?![\p{L}\p{N}])/gu) ?? [];
  if (scripts.some((s) => text.includes(s))) return 1;
  const all = wordsOf(norm(about));
  const mine = [...new Set(wordsOf(norm(message)).filter((w) => w.length >= 4))];
  const common = mine.filter((w) => all.some((s) => sameWord(w, s)));
  return common.length >= 2 && common.length / mine.length >= 0.6 ? common.length / mine.length : 0;
}

/** «(ранее «Стрела»)»: прежнее значение в памяти только путает. */
export const withoutPast = (text: string): string =>
  text
    .replace(
      /\s*\((?:ранее|раньше|прежде|до этого|был[аои]?|вместо|переезд|переехал\S*)(?=[\s:])[^)]*\)/giu,
      "",
    )
    .trim();

const sameNumbers = (a: string, b: string) => {
  const [x, y] = [new Set(numbersIn(norm(a))), new Set(numbersIn(norm(b)))];
  return x.size === y.size && [...x].every((n) => y.has(n));
};

const NEGATION = /(?<!\p{L})(?:не|ни|без|нельзя)\s+(\p{L}+)/gu;
const negated = (text: string) => [...norm(text).matchAll(NEGATION)].map((m) => m[1] as string);

/** «Сын ест рыбу» и «Сын не ест рыбу»: слова те же, а смысл обратный (BUG-056). */
function opposite(a: string, b: string): boolean {
  const flips = (x: string, y: string) => {
    const no = negated(y);
    const words = wordsOf(norm(y));
    return negated(x).some((w) => words.some((s) => sameForm(w, s)) && !no.some((s) => sameForm(w, s)));
  };
  return flips(a, b) || flips(b, a);
}

/** Как sameWord, но и для коротких слов: «ест» и «есть» — разные. */
const sameForm = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && sameWord(a, b));

/** Та же мысль другими словами. */
export const alike = (a: string, b: string): boolean =>
  sameNumbers(a, b) &&
  !opposite(a, b) &&
  Math.max(share(a, b), share(b, a)) >= 0.7 &&
  Math.min(share(a, b), share(b, a)) >= 0.4;

/** Всё, что есть в `text`, уже сказано в `entry`: одно новое слово — уже новость («директор», а не «руководитель»). */
export function covered(text: string, entry: string): boolean {
  const have = new Set(numbersIn(norm(entry)));
  const latin = [...norm(text).matchAll(LATIN)].map(([m]) => m.replace(/[.,:]+$/, ""));
  return (
    numbersIn(norm(text)).every((n) => have.has(n)) &&
    latin.every((w) => norm(entry).includes(w)) &&
    !opposite(text, entry) &&
    share(text, entry) === 1
  );
}

/**
 * Запись `text` можно убрать: `entry` говорит всё то же. Строже covered: здесь важны и связки, «её зовут
 * Дина» — не то же самое, что подпись «Дина».
 */
export const repeated = (text: string, entry: string): boolean => {
  const all = wordsOf(norm(entry));
  return (
    covered(text, entry) &&
    wordsOf(norm(text)).every(
      (w) => w.length < 4 || /^(человек|пользовател)/.test(w) || all.some((s) => sameWord(w, s)),
    )
  );
};
