import { asked, changesIn, onlyNow, ownWords, related, repeated, repeating, swapped } from "./learn-words.js";
import type { MemoryOrigin, MemoryStore, MemoryTarget } from "./memory.js";
import type { SkillStore } from "./skills.js";
import type { SessionStore } from "./store/store.js";

/**
 * Уборка памяти и навыков (P6-06, D-099): раз в неделю, когда модель свободна. Модель только отвечает на
 * короткие вопросы об одной записи, правит память код. Записи человека и то, что он поправил или вернул,
 * не трогаем. Каждая правка — строка журнала с причиной, её можно отменить.
 */

const DAY = 24 * 60 * 60_000;
export const TIDY_EVERY = 7 * DAY;
/** Навык никто не открывал столько: в списке он отмечен как устаревший, потом уходит в архив. */
export const SKILL_STALE = 14 * DAY;
export const SKILL_ARCHIVE = 30 * DAY;
const MAX_ENTRY = 240;
/** О скольких последних словах человека спрашивать по одной записи. */
const MAX_LATER = 4;

export interface TidyReport {
  removed: Array<{ text: string; why: string }>;
  changed: Array<{ was: string; text: string; why: string }>;
  /** Навыки, убранные в архив. */
  archived: string[];
  /** Старые копии картинок, расшифровки и выводы команд. */
  files: number;
  bytes: number;
}

export const emptyTidy = (): TidyReport => ({ removed: [], changed: [], archived: [], files: 0, bytes: 0 });

export interface TidyOptions {
  store: SessionStore;
  memory: MemoryStore;
  skills?: SkillStore | undefined;
  now: Date;
  /** Один вопрос модели и её ответ. Прервали — бросает. */
  ask: (system: string, user: string, maxTokens: number) => Promise<string>;
}

const ONCE = `Агент записал это в свою память, разбирая чат. Ниже запись и слова пользователя, из которых она сделана. Реши, останется ли запись верной и нужной в других чатах через месяц.

Ответь одним словом:
постоянное — кто пользователь и его близкие, его правила и предпочтения, люди, компании, поставщики, адреса, порядок работы, как устроен его проект;
разовое — касалось только той задачи: что сделать в одном документе и как он выглядит, событие на днях, поломка, имя файла, который был в той задаче.

Сомневаешься — постоянное.`;

const ABOUT = `Перед тобой запись из памяти агента и слова пользователя, из которых она сделана. О чём запись? Ответь одной буквой.

А — кто пользователь, его близкие, их особенности и вещи
Б — правило, привычка или предпочтение
В — человек, компания, поставщик, адрес, цена, срок, расписание, порядок работы
Г — как устроен проект: команда, порт, папка, название
Д — что сделать, добавить или как оформить в одном документе
Е — что сейчас сломано, не проходит или не работает; событие на днях
Ж — в каком файле лежали данные для той задачи или как назван её результат`;

const SWAP = `В памяти агента есть старая запись, а позже стало известно новое. Найди в старой записи то, что новое отменяет: прежнюю должность того же человека, прежний адрес того же места, прежнюю цену, срок, порт или имя того же самого.

Ответь одним JSON:
{"about": "что именно говорит старая запись", "new_about": "что именно говорит новое", "was": "самый короткий кусок старой записи, который больше не верен: одно имя, число, адрес или слово, точно как в ней", "now": "чем заменить этот кусок, словами из нового"}

Всё остальное в старой записи останется как есть, поэтому в was не бери то, о чём новое молчит. Если новое о другом человеке, месте, предмете или деле, или старая запись остаётся верной, поставь "was": null.

Примеры:
Старая: Офис на Абая 10, вход со двора. Новое: Офис теперь на Сатпаева 3 → {"about": "адрес офиса", "new_about": "адрес офиса", "was": "Абая 10", "now": "Сатпаева 3"}
Старая: Офис на Абая 10, вход со двора. Новое: Склад на Сатпаева 3 → {"about": "адрес офиса", "new_about": "адрес склада", "was": null, "now": null}
Старая: Марат — водитель, звонить с утра. Новое: Водитель теперь Асет → {"about": "кто водитель", "new_about": "кто водитель", "was": "Марат", "now": "Асет"}
Старая: Марат — водитель. Новое: Марат ездит на «Газели» → {"about": "кем работает Марат", "new_about": "машина Марата", "was": null, "now": null}`;

const STILL = `Перед тобой старая запись и то, что стало известно позже. Осталась ли старая запись верной целиком?

Ответь одним словом:
верна — новое о другом человеке, месте, предмете или деле, или только дополняет её;
устарела — новое называет другое значение того же самого: другую должность того же человека, другой адрес того же склада, другую цену того же товара.`;

const FITS = `Агент поправил запись в памяти по словам пользователя. Проверь, сказал ли пользователь именно это.

Ответь одним словом:
да — новое значение стоит на своём месте: пользователь говорил о том же самом;
нет — пользователь говорил о другом: это значение не от того предмета, дела или человека.`;

interface Entry {
  text: string;
  target: MemoryTarget;
  /** Запись агента: человек её не писал, не правил и не возвращал. */
  own: boolean;
  /** Слова человека, из которых она сложилась, и когда он это сказал. */
  words: string;
  at: string;
  origin: MemoryOrigin;
}

interface Said {
  text: string;
  at: string;
  origin: MemoryOrigin;
}

export async function tidyMemory(o: TidyOptions, report: TidyReport): Promise<void> {
  const said = o.store.humanMessages().flatMap((item): Said[] => {
    const text = ownWords(item.text);
    const { threadId, turnId, id: itemId } = item;
    return text ? [{ text, at: item.createdAt, origin: { threadId, turnId, itemId, quote: text } }] : [];
  });
  const now = () => entries(o.memory, said);
  repeats(o.memory, now, report);
  for (const e of now()) if (e.own) await oneOff(o, e, report);
  await outdated(o, now, said, report);
  // после правки две записи могли сказать одно и то же
  repeats(o.memory, now, report);
}

/** Записи памяти вместе с тем, откуда они. */
function entries(memory: MemoryStore, said: Said[]): Entry[] {
  return memory.readAll().flatMap((f) =>
    f.entries.map((text): Entry => {
      const born = memory.bornIn(text);
      const words: string[] = [];
      let e = born;
      // правленая запись держится и на словах, из которых была прежняя
      for (let i = 0; e && i < 5; i++) {
        const turn = e.turnId;
        words.push(
          e.quote ??
            said
              .filter((s) => s.origin.turnId === turn)
              .map((s) => s.text)
              .join("\n"),
        );
        e = e.action === "replace" && e.entryBefore ? memory.bornIn(e.entryBefore) : undefined;
      }
      const item = said.find((s) => s.origin.itemId === born?.itemId);
      return {
        text,
        target: f.target,
        own: born?.source === "agent",
        words: words.filter(Boolean).reverse().join("\n"),
        at: item?.at ?? born?.at ?? "",
        origin: born
          ? {
              ...(born.threadId ? { threadId: born.threadId } : {}),
              ...(born.turnId ? { turnId: born.turnId } : {}),
              ...(born.itemId ? { itemId: born.itemId } : {}),
              ...(born.quote !== undefined ? { quote: born.quote } : {}),
            }
          : {},
      };
    }),
  );
}

const short = (text: string) => (text.length > 120 ? `${text.slice(0, 117)}…` : text);

function remove(memory: MemoryStore, e: Entry, why: string, report: TidyReport): void {
  const r = memory.apply({ action: "remove", target: e.target, old_text: e.text }, { ...e.origin, why });
  if (!r.isError) report.removed.push({ text: e.text, why });
}

/** Запись, которую целиком повторяет другая. Человек сказал это сам или позже — остаётся его слово. */
function repeats(memory: MemoryStore, now: () => Entry[], report: TidyReport): void {
  for (;;) {
    const all = now();
    const pair = all.flatMap((a) => {
      if (!a.own) return [];
      const wider = all.find(
        (b) =>
          b !== a &&
          repeated(a.text, b.text) &&
          (!repeated(b.text, a.text) ||
            !b.own ||
            b.at > a.at ||
            (b.at === a.at && all.indexOf(b) < all.indexOf(a))),
      );
      return wider ? [{ a, wider }] : [];
    })[0];
    if (!pair) return;
    const before = report.removed.length;
    remove(memory, pair.a, `повтор: «${short(pair.wider.text)}»`, report);
    if (report.removed.length === before) return;
  }
}

/** Касалось одной задачи. Одному ответу модели не верим: нужен второй или признак в самих словах. */
async function oneOff(o: TidyOptions, e: Entry, report: TidyReport): Promise<void> {
  if (!e.words || asked(e.words) || repeating(e.text)) return;
  const about = `Запись: ${e.text}\n\nСлова пользователя:\n${e.words}`;
  if (!/^\W*разов/i.test(plain(await o.ask(ONCE, about, 12)))) return;
  if (!onlyNow(e.text, e.words) && !/^\W*[дежde](?!\p{L})/iu.test(plain(await o.ask(ABOUT, about, 4))))
    return;
  remove(o.memory, e, "касалось только одной задачи", report);
}

const plain = (answer: string) => answer.replace(/[*«"]/g, "").trim();

/** Позже человек сказал другое, а запись осталась прежней. */
async function outdated(o: TidyOptions, now: () => Entry[], said: Said[], report: TidyReport): Promise<void> {
  for (const { text } of now()) {
    // запись по пути меняется, поэтому каждый раз берём её нынешний вид
    let e = now().find((x) => x.text === text);
    if (!e?.own) continue;
    const at = e.at;
    const newer: Array<Said & { entry?: string }> = [
      ...now()
        .filter((b) => b.at > at && b.text !== text && related(b.text, text))
        .map((b) => ({ text: b.text, at: b.at, origin: b.origin, entry: b.text })),
      ...said
        .filter((s) => s.at > at)
        .flatMap((s) => changesIn(s.text, text).map((t) => ({ ...s, text: t })))
        .slice(-MAX_LATER),
    ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    for (const n of newer) {
      const next = await renewed(o, e, n);
      if (!next) continue;
      const why = `изменилось: «${short(n.text)}»`;
      // новое значение уже есть отдельной записью, и больше прежняя ничего не говорила
      if (n.entry && repeated(next, n.entry)) {
        remove(o.memory, e, why, report);
        break;
      }
      const r = o.memory.apply(
        { action: "replace", target: e.target, old_text: e.text, text: next },
        { ...n.origin, why },
      );
      if (r.isError) continue;
      report.changed.push({ was: e.text, text: next, why });
      e = now().find((x) => x.text === next);
      if (!e) break;
    }
  }
}

/** Запись с новым значением; null — менять нечего. Место показывает модель, правит и сверяет код. */
async function renewed(o: TidyOptions, e: Entry, n: Said): Promise<string | null> {
  const answer = await o.ask(SWAP, `Старая: ${e.text}\nНовое: ${n.text}`, 200);
  let v: { was?: unknown; now?: unknown };
  try {
    v = JSON.parse(answer.slice(answer.indexOf("{"), answer.indexOf("}") + 1)) as typeof v;
  } catch {
    return null;
  }
  if (typeof v?.was !== "string" || typeof v.now !== "string") return null;
  const next = swapped(e.text, v.was, v.now, n.text);
  if (!next || next.length > MAX_ENTRY) return null;
  const still = plain(await o.ask(STILL, `Старая запись: ${e.text}\n\nСтало известно: ${n.text}`, 8));
  if (!/^\W*устар/i.test(still)) return null;
  // значение могло встать не туда: «собирают командой berkut-7»
  const fits = plain(
    await o.ask(FITS, `Было: ${e.text}\nСтало: ${next}\n\nПользователь сказал: ${n.text}`, 4),
  );
  return /^\W*да(?!\p{L})/iu.test(fits) ? next : null;
}

/** Когда навыком последний раз пользовались; правка тоже считается. */
function skillsIdle(store: SessionStore, skills: SkillStore, now: Date): Map<string, number> {
  const uses = store.skillUses();
  return new Map(
    [...skills.agentOwned()].map(([name, last]) => {
      const used = Date.parse(uses.get(name) ?? last.at);
      return [name, now.getTime() - Math.max(used, Date.parse(last.at))];
    }),
  );
}

/** Сколько дней своим навыком не пользовались; меньше двух недель — ещё не о чем говорить. */
export function staleSkills(store: SessionStore, skills: SkillStore, now: Date): Map<string, number> {
  return new Map(
    [...skillsIdle(store, skills, now)].flatMap(([name, idle]) =>
      idle >= SKILL_STALE ? [[name, Math.floor(idle / DAY)] as const] : [],
    ),
  );
}

export function tidySkills(o: TidyOptions, report: TidyReport): void {
  const { skills } = o;
  if (!skills) return;
  for (const [name, idle] of skillsIdle(o.store, skills, o.now))
    if (idle >= SKILL_ARCHIVE && skills.archive(name, `не был нужен ${Math.floor(idle / DAY)} дней`))
      report.archived.push(name);
}
