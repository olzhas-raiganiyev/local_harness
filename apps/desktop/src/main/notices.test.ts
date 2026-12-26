import type { ScheduleNotice } from "@harness/protocol";
import { expect, it } from "vitest";
import { Notices, type SystemNotice } from "./notices.js";

function setup() {
  const made: Array<{ title: string; body: string; closed: boolean; fire: (e: string, x?: string) => void }> =
    [];
  const opened: Array<string | undefined> = [];
  const failed: string[] = [];
  const state = { watching: false };
  const notices = new Notices({
    watching: () => state.watching,
    make: (text) => {
      const on = new Map<string, (e?: unknown, error?: string) => void>();
      const box = { ...text, closed: false, fire: (e: string, x?: string) => on.get(e)?.({}, x) };
      made.push(box);
      return {
        on: (event: string, cb: () => void) => on.set(event, cb),
        show: () => {},
        close: () => {
          box.closed = true;
          box.fire("close");
        },
      } as SystemNotice;
    },
    open: (id) => opened.push(id),
    failed: (e) => failed.push(e),
  });
  return { notices, made, opened, failed, state };
}
const done: ScheduleNotice = {
  scheduleId: "sch_1",
  title: "Цены",
  kind: "done",
  text: "Creed от 176 330 ₸",
  threadId: "thr_1",
};

it("окно не на виду: уведомление открывает чат запуска", () => {
  const s = setup();
  s.notices.take(done);
  expect(s.made[0]).toMatchObject({ title: "Цены", body: "Готово. Creed от 176 330 ₸" });
  s.made[0]?.fire("click");
  expect(s.opened).toEqual(["thr_1"]);
});

it("окно перед глазами: система молчит", () => {
  const s = setup();
  s.state.watching = true;
  s.notices.take(done);
  expect(s.made).toEqual([]);
});

it("новое уведомление того же чата заменяет прежнее, открытый чат убирает своё", () => {
  const s = setup();
  s.notices.take({ ...done, kind: "waiting", text: "Ждёт твоего разрешения: нажать «Купить»" });
  s.notices.take(done);
  expect(s.made.map((m) => m.closed)).toEqual([true, false]);
  s.notices.drop("thr_1");
  s.notices.drop("thr_2");
  expect(s.made.map((m) => m.closed)).toEqual([true, true]);
});

it("задача не началась: открывать нечего, кроме расписания; отказ системы записан", () => {
  const s = setup();
  s.notices.take({ scheduleId: "sch_1", title: "Цены", kind: "held", text: "Модель не загружена" });
  expect(s.made[0]?.body).toBe("Пока не запустилась. Модель не загружена");
  s.made[0]?.fire("click");
  expect(s.opened).toEqual([undefined]);
  s.notices.take(done);
  s.made[1]?.fire("failed", "нет разрешения");
  expect(s.failed).toEqual(["нет разрешения"]);
});
