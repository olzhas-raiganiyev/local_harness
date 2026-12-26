import { expect, it } from "vitest";
import { SessionStore } from "./store.js";

it("новый чат: время в ответе то же, что в базе, даже если часы успели сдвинуться (BUG-061)", () => {
  let ms = Date.parse("2026-12-26T10:00:00Z");
  const store = new SessionStore({ path: ":memory:", now: () => new Date(ms++) });
  const thread = store.createThread({ cwd: "/p", model: "m" });
  expect(store.getThread(thread.id)).toEqual(thread);
  store.close();
});
