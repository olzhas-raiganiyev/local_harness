#!/usr/bin/env node
import { versionInfo } from "./index.js";

const [cmd] = process.argv.slice(2);

if (cmd === "--version" || cmd === "-v" || cmd === "version") {
  console.log(versionInfo());
} else {
  console.log("harness: команды появятся в фазе 1 (run, eval). Сейчас: harness --version");
  process.exitCode = cmd ? 1 : 0;
}
