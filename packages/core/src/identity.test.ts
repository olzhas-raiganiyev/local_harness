import { AGENT_NAME, APP_NAME } from "@harness/protocol";
import { expect, it } from "vitest";
import { defaultSystemPrompt } from "./harness.js";

it("модель знает, как её зовут, в каком она приложении и что она за модель (BUG-046)", () => {
  const prompt = defaultSystemPrompt({ cwd: "/Проба", model: "qwen/qwen3.8-27b" });
  expect(prompt).toContain(`Ты — ${AGENT_NAME},`);
  expect(prompt).toContain(`в приложении ${APP_NAME}.`);
  expect(prompt).toContain("на модели Qwen3.8 27B.");
  expect(prompt).toContain("Рабочая папка: /Проба\n");
});
