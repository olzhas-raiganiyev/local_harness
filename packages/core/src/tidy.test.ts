import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelError } from "@harness/model";
import { logTitle, RpcClient, TIDY_TOOL } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deferred, FakeModel, waitUntil } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { openHarness } from "./harness.js";
import { newId } from "./ids.js";
import { Journal } from "./journal.js";
import { DEFAULT_LEARN, Learner } from "./learn.js";
import { alike, asked, changesIn, covered, repeated, repeating, swapped } from "./learn-words.js";
import { type MemoryOrigin, MemoryStore } from "./memory.js";
import { skillHint } from "./nudges.js";
import { BrowserBroker } from "./server/browser-broker.js";
import { ApprovalBroker, QuestionBroker, RpcServer } from "./server/rpc-server.js";
import { SkillStore } from "./skills.js";
import { SessionStore } from "./store/store.js";
import { staleSkills } from "./tidy.js";
import { tidyFiles } from "./tidy-files.js";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
let dir: string;
let clock: Date;
let store: SessionStore;
let memory: MemoryStore;
let skills: SkillStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-tidy-"));
  clock = new Date(2026, 0, 5, 9);
  store = new SessionStore({ path: ":memory:", now: () => clock });
  memory = new MemoryStore({ dir: join(dir, "memory") }, store);
  skills = new SkillStore({ dir: join(dir, "skills") }, store);
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

/** Законченный чат из одного сообщения; возвращает, откуда взята запись. */
function said(text: string, more: { parent?: boolean } = {}): Required<Omit<MemoryOrigin, "why">> {
  later(MIN);
  const parent = more.parent ? { parent: { threadId: said("родитель").threadId, itemId: "itm_x" } } : {};
  const { id: threadId } = store.createThread({ cwd: dir, model: "m", title: "Чат", ...parent });
  const { turnId } = store.enqueue(threadId, { text, mode: "queue" });
  store.startTurn(turnId);
  const [item] = store.consumeInbox(turnId, 1);
  store.finishTurn(turnId, "completed");
  store.setLearned(threadId, clock.toISOString());
  return { threadId, turnId, itemId: item?.id ?? "", quote: text };
}

/** Запись, которую агент сделал сам, разбирая чат. */
function note(text: string, words = text, target: "user" | "memory" = "memory"): void {
  const r = memory.apply({ action: "add", target, text }, said(words));
  expect(r.isError, r.content).toBe(false);
}

type Ask = "once" | "about" | "swap" | "still" | "fits";
/** Модель по смыслу вопроса: ответ зависит от записи. Не сказано — «менять нечего». */
function model(answers: Partial<Record<Ask, (user: string) => string>> = {}): FakeModel {
  const calls: Ask[] = [];
  const m = new FakeModel((req) => {
    const system = String(req.messages[0]?.content);
    const user = String(req.messages[1]?.content);
    const kind: Ask = system.includes("разовое —")
      ? "once"
      : system.includes("одной буквой")
        ? "about"
        : system.includes('"was"')
          ? "swap"
          : system.includes("устарела —")
            ? "still"
            : "fits";
    calls.push(kind);
    const quiet = { once: "постоянное", about: "В", swap: '{"was": null}', still: "верна", fits: "да" }[kind];
    return { text: answers[kind]?.(user) ?? quiet };
  });
  return Object.assign(m, { kinds: calls });
}
const kinds = (m: FakeModel) => (m as FakeModel & { kinds: Ask[] }).kinds;

const learner = (client: FakeModel, more: object = {}) =>
  new Learner({
    ...DEFAULT_LEARN,
    store,
    client,
    memory,
    skills,
    model: () => "fake",
    now: () => clock,
    ...more,
  });
const remembered = () => memory.readAll().flatMap((f) => f.entries);
const last = () => memory.log(1)[0];

describe("сравнение записей", () => {
  it("«не» меняет смысл на обратный (BUG-056)", () => {
    expect(covered("Сын ест рыбу", "Сын не ест рыбу")).toBe(false);
    expect(covered("Сын не ест рыбу", "Сын ест рыбу")).toBe(false);
    expect(alike("Сын ест рыбу", "Сын не ест рыбу")).toBe(false);
    expect(alike("Чай пьёт с сахаром", "Чай пьёт без сахара")).toBe(false);
    expect(covered("Маме дарят хрупкое", "Маме нельзя хрупкое")).toBe(false);
    expect(covered("Дочь не ест мясо", "Сын ест всё, дочь не ест мясо")).toBe(true);
    expect(
      covered("Письма не длиннее пяти предложений", "Письма не длиннее пяти предложений, без шуток"),
    ).toBe(true);
  });

  it("повтор — это когда запись говорит всё то же", () => {
    const signature = "Подпись в письмах: «Дина Ержанова, директор по закупкам»";
    expect(repeated("Подпись: «Дина Ержанова, директор по закупкам»", signature)).toBe(true);
    expect(repeated("Пользователя зовут Дина Ержанова", signature)).toBe(false);
  });

  it("то, что повторяется, разовым не бывает", () => {
    expect(repeating("Аренда склада — 260 000 тенге в месяц")).toBe(true);
    expect(repeating("Розы возит Назым, по средам")).toBe(true);
    expect(repeating("Печатают всегда с двух сторон")).toBe(true);
    expect(repeating("Сборка проекта падает")).toBe(false);
    expect(repeating("Ценник хранится в rozy.md")).toBe(false);
    expect(repeating("Встреча в среду")).toBe(false);
  });

  it("в записи меняется только названный кусок, и только на слова человека", () => {
    const was = "Склад на Рыскулова 57, приём с 9 до 18";
    const words = "Склад переехал на Сейфуллина 12";
    expect(swapped(was, "Рыскулова 57", "Сейфуллина 12", words)).toBe(
      "Склад на Сейфуллина 12, приём с 9 до 18",
    );
    // чего человек не говорил
    expect(swapped(was, "Рыскулова 57", "Абая 3", words)).toBeNull();
    // куска в записи нет
    expect(swapped(was, "Абая 3", "Сейфуллина 12", words)).toBeNull();
    // значение другого вида: порт не станет именем, а время не пропадёт
    expect(swapped("Отчёты сдают в PDF", "в PDF", "Мурату", "Отчёты отправляем Мурату")).toBeNull();
    expect(
      swapped("Логи стенда — в /var/berkut", "/var/berkut", "berkut-7", "Стенд теперь berkut-7"),
    ).toBeNull();
    expect(
      swapped(
        "Курьер — Данияр, звонить до 18:00",
        "Данияр, звонить до 18:00",
        "Ильяс",
        "Курьер теперь Ильяс",
      ),
    ).toBeNull();
    expect(swapped("Сервер слушает порт 8080", "8080", "порт 9090", "Сервер теперь: порт 9090")).toBe(
      "Сервер слушает порт 9090",
    );
    // значение не от того: рядом в записи совсем другие слова
    expect(
      swapped(
        "«Беркут» собирают командой task sborka",
        "task sborka",
        "berkut-7",
        "«Беркут» теперь на berkut-7",
      ),
    ).toBeNull();
    // запись целиком — это уже другая мысль
    expect(
      swapped("Поставщик зерна — «Лес»", "Поставщик зерна — «Лес»", "Поставщик молока", words),
    ).toBeNull();
  });

  it("слова о перемене берутся, а похожая просьба на один раз — нет", () => {
    const entry = "Склад на Рыскулова 57";
    expect(changesIn("Привет. Склад теперь на Сейфуллина 12. Напиши поставщику", entry)).toEqual([
      "Склад теперь на Сейфуллина 12.",
    ]);
    expect(changesIn("Посчитай остатки: склад на Рыскулова 57", entry)).toEqual([]);
    expect(changesIn("Сегодня склад уже не работает", entry)).toEqual([]);
    expect(asked("Запомни: файл отчёта — itog.md")).toBe(true);
    expect(asked("Собери отчёт в itog.md")).toBe(false);
  });
});

describe("уборка памяти", () => {
  it("повтор уходит, полная запись остаётся; причина — в журнале, и правку можно отменить", async () => {
    note("Поставщик зерна — «Лес»");
    note("Поставщики кофейни: зерно — «Лес», молоко — «Луг»; поставщик зерна привозит до 10");
    const report = await learner(model()).tidy();
    expect(remembered()).toEqual([
      "Поставщики кофейни: зерно — «Лес», молоко — «Луг»; поставщик зерна привозит до 10",
    ]);
    expect(report.removed).toHaveLength(1);
    expect(last()).toMatchObject({
      action: "remove",
      source: "agent",
      why: expect.stringContaining("повтор"),
    });
    memory.undo(last()?.id ?? 0);
    expect(remembered()).toHaveLength(2);
    // человек вернул запись — уборка её больше не трогает
    await learner(model({ once: () => "разовое", about: () => "Д" })).tidy();
    expect(remembered()).toContain("Поставщик зерна — «Лес»");
  });

  it("разовое уходит, только если это подтвердил второй ответ или сами слова", async () => {
    note("Столбцы на графике — красные", "Сделай столбцы на графике красными");
    note("График смен хранится в shifts.csv", "Собери график смен из shifts.csv");
    note("Поставщик бумаги — «Каскад»", "Напиши письмо «Каскаду», это поставщик бумаги");
    const m = model({ once: () => "**Разовое**", about: (u) => (u.includes("Столбцы") ? "Д" : "В") });
    await learner(m).tidy();
    expect(remembered()).toEqual(["Поставщик бумаги — «Каскад»"]);
    // про файл второй вопрос не нужен: имя файла задачи и так признак
    expect(kinds(m).filter((k) => k === "about")).toHaveLength(2);
  });

  it("что человек просил запомнить, разовым не считается", async () => {
    note("Отчёт лежит в itog.md", "Запомни: отчёт лежит в itog.md");
    const m = model({ once: () => "разовое", about: () => "Ж" });
    await learner(m).tidy();
    expect(remembered()).toHaveLength(1);
    expect(m.requests).toHaveLength(0);
  });

  it("записи человека не трогает и не переспрашивает", async () => {
    memory.edit("user", "- Столбцы на графике — красные\n- Столбцы — красные\n", "");
    const m = model({ once: () => "разовое", about: () => "Д" });
    const report = await learner(m).tidy();
    expect(remembered()).toHaveLength(2);
    expect(report.removed).toEqual([]);
    expect(m.requests).toHaveLength(0);
  });

  it("новая должность попадает во все записи, где осталась прежняя", async () => {
    note("Подпись в письмах: «Дина Ержанова, руководитель закупок»");
    note(
      "Пользователя зовут Дина Ержанова, она директор по закупкам",
      "Меня повысили, я директор по закупкам",
    );
    const m = model({
      swap: () => '{"was": "руководитель закупок", "now": "директор по закупкам"}',
      still: () => "устарела",
    });
    const report = await learner(m).tidy();
    expect(remembered()[0]).toBe("Подпись в письмах: «Дина Ержанова, директор по закупкам»");
    expect(report.changed).toHaveLength(1);
    expect(last()).toMatchObject({ action: "replace", why: expect.stringContaining("изменилось") });
    // держится на новых словах: в следующий раз спрашивать уже не о чем
    const again = model({
      swap: () => '{"was": "директор", "now": "руководитель"}',
      still: () => "устарела",
    });
    await learner(again).tidy();
    expect(kinds(again)).not.toContain("swap");
  });

  it("перемену, которую разбор пропустил, находит в словах человека", async () => {
    note("Склад на Рыскулова 57, приём с 9 до 18");
    said("Напиши поставщикам: склад теперь на Сейфуллина 12.");
    // помощнику пишет агент, а не человек: его слова не в счёт
    said("Склад теперь на Абая 3.", { parent: true });
    const m = model({
      swap: (u) => `{"was": "Рыскулова 57", "now": "${u.includes("Абая") ? "Абая 3" : "Сейфуллина 12"}"}`,
      still: () => "устарела",
    });
    await learner(m).tidy();
    expect(remembered()).toEqual(["Склад на Сейфуллина 12, приём с 9 до 18"]);
    expect(kinds(m).filter((k) => k === "swap")).toHaveLength(1);
  });

  it("хоть один ответ против или непонятен — запись остаётся", async () => {
    note("Бухгалтер — Алия, отчёты ей до десятого числа");
    note("Юрист — Алия Нурланова, ей договоры на проверку");
    const swap = () => '{"was": "Бухгалтер", "now": "Юрист"}';
    await learner(model({ swap })).tidy();
    await learner(model({ swap, still: () => "устарела", fits: () => "Нет" })).tidy();
    await learner(model({ swap: () => "Не знаю", still: () => "устарела" })).tidy();
    expect(remembered()[0]).toBe("Бухгалтер — Алия, отчёты ей до десятого числа");
  });
});

describe("навыки без дела", () => {
  const body = "## Порядок\n\n> Собери итоги, проверь архив, впиши строку в журнал расходов";
  const put = (name = "close-month") =>
    skills.put(name, "Закрыть месяц: итоги, архив и журнал", body, said("Закрой месяц: собери итоги"));
  const names = () => skills.list(skills.dir).map((s) => s.name);

  it("через две недели отмечен, через месяц в архиве; вернуть можно из журнала", async () => {
    put();
    later(13 * DAY);
    expect(staleSkills(store, skills, clock).size).toBe(0);
    later(2 * DAY);
    expect(staleSkills(store, skills, clock).get("close-month")).toBe(15);
    await learner(model()).tidy();
    expect(names()).toEqual(["close-month"]);
    later(15 * DAY);
    const report = await learner(model()).tidy();
    expect(report.archived).toEqual(["close-month"]);
    expect(names()).toEqual([]);
    const [old] = skills.archived();
    expect(old).toMatchObject({ name: "close-month", description: "Закрыть месяц: итоги, архив и журнал" });
    expect(skills.log(1)[0]).toMatchObject({ action: "archive", why: "не был нужен 30 дней" });
    skills.undo(old?.change ?? 0);
    expect(names()).toEqual(["close-month"]);
    expect(skills.archived()).toEqual([]);
    // вернул человек — больше не убираем
    later(60 * DAY);
    expect((await learner(model()).tidy()).archived).toEqual([]);
  });

  it("навык, которым пользуются, остаётся", async () => {
    put();
    later(29 * DAY);
    const o = said("Закрой ещё один месяц");
    store.recordItem(
      {
        id: newId("itm"),
        threadId: o.threadId,
        turnId: o.turnId,
        createdAt: clock.toISOString(),
        type: "toolCall",
        callId: "c1",
        tool: "skill_view",
        arguments: '{"name": "close-month"}',
        status: "completed",
        content: "",
      },
      1,
    );
    later(20 * DAY);
    expect(staleSkills(store, skills, clock).get("close-month")).toBe(20);
    expect((await learner(model()).tidy()).archived).toEqual([]);
  });

  it("поправленный человеком и написанный им навык не убирается", async () => {
    put();
    const text = skills.text("close-month");
    skills.edit("close-month", text.replace("проверь архив", "проверь оба архива"), text);
    mkdirSync(join(skills.dir, "my-own"), { recursive: true });
    writeFileSync(
      join(skills.dir, "my-own", "SKILL.md"),
      "---\nname: my-own\ndescription: Мой\n---\n\nШаги\n",
    );
    later(90 * DAY);
    expect((await learner(model()).tidy()).archived).toEqual([]);
    expect(names()).toEqual(["close-month", "my-own"]);
  });

  it("такая же работа достаёт навык из архива", async () => {
    put();
    later(31 * DAY);
    await learner(model()).tidy();
    expect(names()).toEqual([]);
    expect(skillHint("Какая погода завтра в Алматы?", skills, [])).toBeNull();
    const text = skillHint("Закрой месяц февраль: итоги, архив, журнал", skills, []);
    expect(text).toContain("из навыка close-month");
    expect(names()).toEqual(["close-month"]);
    expect(skills.log(1)[0]).toMatchObject({ action: "undo", source: "agent", why: "снова понадобился" });
    // агент вернул сам — навык по-прежнему его, и срок считается заново
    expect(staleSkills(store, skills, clock).size).toBe(0);
    later(31 * DAY);
    expect((await learner(model()).tidy()).archived).toEqual(["close-month"]);
  });
});

describe("старые копии файлов", () => {
  const hash = "0123456789abcdef0123456789abcdef";
  const file = (path: string, days: number) => {
    const p = join(dir, path);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, "12345");
    const at = new Date(clock.getTime() - days * DAY);
    utimesSync(p, at, at);
    return p;
  };

  it("уходят старше месяца; свежие, нужные живым чатам и чужие остаются", async () => {
    const gone = [
      file(`images/${hash}.jpg`, 31),
      file(`transcripts/${hash}.json`, 40),
      file(`transcripts/${hash}.frames-2.json`, 40),
      file(`previews/${hash}.pdf`, 31),
      file("tool-output/bash-mabc12-0a1b2c.txt", 31),
    ];
    const kept = [
      file(`images/${hash.replace("0", "f")}.jpg`, 29),
      file("images/moya.jpg", 300),
      file("tool-output/bash-mabc13-0a1b2c.txt", 31),
      file("attachments/att_0123456789ab/dogovor.pdf", 300),
      file("state.db", 300),
    ];
    const r = await tidyFiles(dir, clock, new Set(["bash-mabc13-0a1b2c.txt"]));
    expect(r).toEqual({ files: 5, bytes: 25 });
    expect(gone.some(existsSync)).toBe(false);
    expect(kept.every(existsSync)).toBe(true);
    // папок нет — убирать нечего
    expect(await tidyFiles(join(dir, "нет"), clock, new Set())).toEqual({ files: 0, bytes: 0 });
  });

  it("файл нужен чату, где недавно что-то было", () => {
    const o = said("Посмотри картинку");
    const call = (path: string) => ({
      id: newId("itm"),
      threadId: o.threadId,
      turnId: o.turnId,
      createdAt: clock.toISOString(),
      type: "toolCall" as const,
      callId: newId("call"),
      tool: "read_file",
      arguments: "{}",
      status: "completed" as const,
      content: `[полный вывод: ${dir}/tool-output/bash-m1-0a1b2c.txt — читай read_file с offset]`,
      images: [{ file: path, width: 1, height: 1, tokens: 3 }],
    });
    store.recordItem(call(`${dir}/images/${hash}.jpg`), 1);
    const since = new Date(clock.getTime() - DAY).toISOString();
    expect([...store.filesInUse(since)].sort()).toEqual([`${hash}.jpg`, "bash-m1-0a1b2c.txt"]);
    expect(store.filesInUse(new Date(clock.getTime() + DAY).toISOString()).size).toBe(0);
  });
});

describe("когда убирать", () => {
  /** Приложение работает неделю, модель свободна. */
  async function week(l: Learner) {
    l.start();
    later(7 * DAY);
    await l.check();
  }

  it("раз в неделю и только в простое; дату помнит база", async () => {
    note("Поставщик зерна — «Лес»");
    const m = model();
    const l = learner(m);
    l.start();
    later(7 * DAY - MIN);
    await l.check();
    expect(m.requests).toHaveLength(0);
    // человек только что писал: модель может понадобиться ему
    l.yieldModel();
    later(MIN);
    await l.check();
    expect(l.state().tidied).toBeUndefined();
    later(2 * MIN);
    await l.check();
    expect(l.state().tidied).toMatchObject({ at: clock.toISOString(), removed: 0, archived: 0 });
    expect(m.requests).toHaveLength(1);
    await l.stop();
    const next = learner(m);
    next.start();
    later(6 * DAY);
    await next.check();
    expect(m.requests).toHaveLength(1);
    later(DAY);
    await next.check();
    expect(m.requests).toHaveLength(2);
    await next.stop();
  });

  it("сообщение человека прерывает уборку, потом она доходит до конца", async () => {
    note("Столбцы на графике — красные", "Сделай столбцы красными");
    const gate = deferred();
    const first = new FakeModel([{ text: "разовое", waitFor: gate.promise }]);
    const l = learner(first);
    l.start();
    later(7 * DAY);
    const run = l.check();
    await waitUntil(() => first.requests.length === 1);
    expect(l.state()).toMatchObject({ waiting: 0, tidying: true });
    l.yieldModel();
    gate.resolve();
    await run;
    expect(l.state().tidying).toBeUndefined();
    expect(l.state().tidied).toBeUndefined();
    expect(remembered()).toHaveLength(1);
    await l.stop();
    const again = learner(model({ once: () => "разовое", about: () => "Д" }));
    await week(again);
    expect(again.state().tidied).toMatchObject({ removed: 1 });
    await again.stop();
  });

  it("модель не отвечает — старые навыки всё равно в архиве, остальное ждёт", async () => {
    skills.put("old-work", "Старая работа", "Шаги", said("Сделай старую работу"));
    note("Поставщик зерна — «Лес»");
    later(40 * DAY);
    const l = learner(
      new FakeModel([{ error: new ModelError("network", "нет связи", { retryable: true }) }]),
    );
    await week(l);
    expect(skills.archived()).toHaveLength(1);
    expect(l.state().tidied).toBeUndefined();
    await l.stop();
  });

  it("запись в журнале: что убрано и почему", async () => {
    note("Столбцы на графике — красные", "Сделай столбцы красными");
    const journal = new Journal({ dir: join(dir, "logs"), server: "http://x" });
    await learner(model({ once: () => "разовое", about: () => "Д" }), { journal }).tidy();
    const { entries } = await journal.list({ limit: 50 });
    const done = entries.find((e) => e.kind === "tool" && e.tool === TIDY_TOOL);
    expect(done && logTitle(done)).toBe("Память прибрана");
    expect(done).toMatchObject({ text: expect.stringContaining("убрано 1") });
    expect(entries.some((e) => e.kind === "request" && e.purpose === "tidy")).toBe(true);
  });
});

it("приложение видит уборку, причину правки, устаревшие и убранные навыки", async () => {
  const harness = await openHarness({
    baseUrl: "http://fake",
    client: model({ once: () => "разовое", about: () => "Д" }),
    dbPath: join(dir, "state.db"),
    permissionHome: null,
    memory: { dir: join(dir, "memory") },
    skills: { dir: join(dir, "skills") },
    learn: DEFAULT_LEARN,
    instructions: false,
  });
  const server = new RpcServer(harness, new ApprovalBroker(), new QuestionBroker(), new BrowserBroker());
  const pair = memoryPair();
  server.connect(pair.server);
  const client = new RpcClient(pair.client);
  try {
    const { store: s, runner, learner: l } = harness;
    const { id: threadId } = s.createThread({ cwd: dir, model: "m", title: "График" });
    const { turnId } = s.enqueue(threadId, { text: "Сделай столбцы красными", mode: "queue" });
    s.startTurn(turnId);
    const [item] = s.consumeInbox(turnId, 1);
    s.finishTurn(turnId, "completed");
    const origin = { threadId, turnId, itemId: item?.id ?? "", quote: "Сделай столбцы красными" };
    runner.memory?.apply({ action: "add", target: "memory", text: "Столбцы на графике — красные" }, origin);
    runner.skills?.put("old-work", "Старая работа", "Шаги", origin);
    await l?.tidy();
    const { learn } = await client.request("memory/read", {});
    expect(learn?.tidied).toMatchObject({ removed: 1, changed: 0 });
    const { entries } = await client.request("memory/log", {});
    expect(entries[0]).toMatchObject({
      action: "remove",
      why: "касалось только одной задачи",
      threadTitle: "График",
    });
    runner.skills?.archive("old-work", "не был нужен 30 дней");
    const { skills: list, archived } = await client.request("skills/list", {});
    expect(list).toEqual([]);
    expect(archived).toMatchObject([{ name: "old-work", description: "Старая работа" }]);
    await client.request("memory/undo", { id: archived?.[0]?.change ?? 0 });
    expect((await client.request("skills/list", {})).skills).toHaveLength(1);
  } finally {
    server.close();
    await harness.close();
  }
});
