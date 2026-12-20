import { randomBytes } from "node:crypto";

/** Сортируемый по времени идентификатор: `thr_m4x9k2a1f3c9e0d2b4a6`. */
export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${randomBytes(6).toString("hex")}`;
}
