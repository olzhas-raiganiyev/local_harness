// Дочерний процесс для теста kill -9: начинает ход, в котором инструмент «hang» висит вечно.
import { appendFileSync } from "node:fs";
import { Runner } from "../runner.js";
import { SessionStore } from "../store/store.js";
import { call, FakeModel, makeTools } from "./fakes.js";

const [dbPath, markerPath, cwd] = process.argv.slice(2);
if (!dbPath || !markerPath || !cwd) throw new Error("usage: crash-child <db> <marker> <cwd>");

const store = new SessionStore({ path: dbPath });
const model = new FakeModel([{ text: "Запускаю", toolCalls: [call("hang", {}, "call_hang")] }]);
const tools = makeTools({
  hang: {
    run: () => {
      appendFileSync(markerPath, "run\n");
      return new Promise(() => {});
    },
  },
});
const runner = new Runner({ store, model, tools, systemPrompt: "SYS" });
runner.start();
const thread = store.createThread({ cwd, model: "fake" });
runner.submit(thread.id, { text: "сделай опасное" });
process.stdout.write(`${thread.id}\n`);
setInterval(() => {}, 1000);
