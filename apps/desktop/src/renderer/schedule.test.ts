import type { Schedule, ScheduleRun, Thread, ThreadInfo } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { daysText, listedThreads, newsCount, nextText, parseTime, runTime } from "./schedule.js";

const now = new Date(2026, 0, 5, 12); // понедельник
const iso = (day: number, h: number) => new Date(2026, 0, day, h).toISOString();

describe("слова расписания", () => {
  it("дни недели", () => {
    expect(daysText([7, 1, 2, 3, 4, 5, 6])).toBe("каждый день");
    expect(daysText([1, 2, 3, 4, 5])).toBe("по будням");
    expect(daysText([6, 7])).toBe("по выходным");
    expect(daysText([5])).toBe("по пятницам");
    expect(daysText([5, 1, 3])).toBe("пн, ср, пт");
  });

  it("время пишут как удобно", () => {
    expect(["9", "930", "0930", "9.30", "21:15", " 7 05 "].map(parseTime)).toEqual([
      "09:00",
      "09:30",
      "09:30",
      "09:30",
      "21:15",
      "07:05",
    ]);
    expect(["", "24:00", "9:75", "утром", "12:"].map(parseTime)).toEqual([null, null, null, null, null]);
  });

  it("когда следующий запуск и когда был прошлый", () => {
    expect(nextText(iso(5, 18), now)).toBe("сегодня в 18:00");
    expect(nextText(iso(6, 9), now)).toBe("завтра в 09:00");
    expect(nextText(iso(9, 9), now)).toBe("пт, 9 января, в 09:00");
    expect(runTime(iso(5, 9), now)).toBe("сегодня, 09:00");
    expect(runTime(iso(4, 9), now)).toBe("вчера, 09:00");
    expect(runTime(iso(2, 9), now)).toBe("2 янв, 09:00");
  });
});

const thread = (id: string, day: number, schedule?: string): Thread => ({
  id,
  title: id,
  cwd: "/p",
  model: "m",
  createdAt: iso(day, 9),
  updatedAt: iso(day, 9),
  archived: false,
  ...(schedule ? { schedule } : {}),
});

it("в списке слева от задачи — последний запуск, работающие, ждущие и открытый", () => {
  const all = [
    thread("ждёт", 1, "a"),
    thread("чат", 1),
    thread("открыт", 2, "a"),
    thread("старый", 3, "a"),
    thread("последний", 4, "a"),
    thread("другая", 1, "b"),
  ];
  const info: Record<string, ThreadInfo> = { ждёт: { status: "waiting" }, старый: { status: "idle" } };
  expect(listedThreads(all, info, "открыт").map((t) => t.id)).toEqual([
    "ждёт",
    "чат",
    "открыт",
    "последний",
    "другая",
  ]);
});

it("число у «Расписания»: ждут ответа и ещё не открыты", () => {
  const run = (status: ScheduleRun["status"], unseen?: true): ScheduleRun => ({
    threadId: "t",
    turnId: "u",
    at: iso(5, 9),
    status,
    ...(unseen ? { unseen } : {}),
  });
  const s = (...runs: ScheduleRun[]) => ({ runs }) as Schedule;
  expect(newsCount([s(run("waiting"), run("done", true), run("done")), s(run("running"))])).toBe(2);
  expect(newsCount([])).toBe(0);
});
