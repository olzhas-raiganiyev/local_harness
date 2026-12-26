import type { ModelState } from "@harness/protocol";
import { expect, it } from "vitest";
import { modelFoot, modelHint } from "./ModelMenu.js";
import { applyEvent, emptyView } from "./state.js";

const models: ModelState["models"] = [
  { key: "qwen/qwen4-35b-a3b", loaded: true, window: 65_536, sizeBytes: 32_149_460_173 },
  { key: "qwen/qwen3.8-27b", loaded: false, window: null, sizeBytes: 22_805_016_658 },
];
const current = { key: "qwen/qwen4-35b-a3b", efforts: [], effort: "none" as const };
const foot = (m: ModelState | null, status: "online" | "reconnecting" = "online") =>
  modelFoot({ status, models: m });

it("внизу слева — модель, с которой идёт работа, а не та, с которой начат чат", () => {
  expect(foot({ current, models })).toEqual({ name: "Qwen4 35B A3B", state: "агент на связи" });
  expect(foot({ current: null, models, loading: "qwen/qwen3.8-27b" })).toEqual({
    name: "Qwen3.8 27B",
    state: "загружается…",
  });
  expect(foot({ current: null, models })).toEqual({
    name: "Нет модели",
    state: "нажми, чтобы выбрать",
  });
  expect(foot({ current: null, models: [] }).state).toBe("LM Studio не отвечает");
  expect(foot(null)).toEqual({ name: "Tulpar AI", state: "агент на связи" });
  expect(foot({ current, models }, "reconnecting").state).toMatch(/связь потеряна/);
});

it("в списке видно, что загружено и сколько займёт остальное", () => {
  expect(models.map(modelHint)).toEqual(["загружена · окно 64K", "не загружена · займёт 23 ГБ"]);
});

it("смена модели приходит в чат событием", () => {
  const at = "2026-12-26T10:00:00.000Z";
  const thread = {
    id: "thr_1",
    title: "т",
    cwd: "/w",
    model: "qwen/qwen3.8-27b",
    createdAt: at,
    updatedAt: at,
    archived: false,
  };
  const e = { type: "thread/modelChanged" as const, threadId: "thr_1", seq: 1, at, model: current.key };
  expect(applyEvent(emptyView(thread), e).thread.model).toBe(current.key);
});
