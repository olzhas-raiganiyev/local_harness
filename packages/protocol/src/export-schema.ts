#!/usr/bin/env node
// Пишет schema/protocol.schema.json. Запуск: pnpm --filter @harness/protocol schema
import { writeFileSync } from "node:fs";
import { protocolJsonSchema } from "./json-schema.js";

const out = new URL("../schema/protocol.schema.json", import.meta.url);
writeFileSync(out, `${JSON.stringify(protocolJsonSchema(), null, 2)}\n`);
console.log(`записано: ${out.pathname}`);
