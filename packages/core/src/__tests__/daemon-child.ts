// Дочерний процесс для теста kill -9 демона: настоящий startDaemon с моделью-сценарием.
import { appendFileSync } from "node:fs";
import { startDaemon } from "../server/daemon.js";
import { call, FakeModel, makeTools } from "./fakes.js";

const [home, mode, marker] = process.argv.slice(2);
if (!home || !mode || !marker) throw new Error("usage: daemon-child <home> <hang|reply> <marker>");

const model =
  mode === "hang"
    ? new FakeModel([{ text: "Запускаю", toolCalls: [call("hang", {}, "call_hang")] }])
    : new FakeModel([{ text: "Вижу, что прошлый ход оборвался. Продолжаю." }]);
const tools = makeTools({
  hang: {
    run: () => {
      appendFileSync(marker, "run\n");
      return new Promise(() => {});
    },
  },
});
const d = await startDaemon({
  home,
  baseUrl: "http://127.0.0.1:9/v1",
  model: "fake",
  approval: "auto",
  harness: { client: model, toolHost: tools },
});
process.stdout.write(`ready ${d.info.port}\n`);
process.on("SIGTERM", () => {
  void d.stop().then(() => process.exit(0));
});
