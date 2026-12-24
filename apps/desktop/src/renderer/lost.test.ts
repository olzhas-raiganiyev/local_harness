import type { Item } from "@harness/protocol";
import { expect, it } from "vitest";
import { lostInTurn, lostTitle } from "./lost.js";

const bash = (metadata: object) => ({ type: "toolCall", tool: "bash", metadata }) as unknown as Item;
const lost = (...paths: string[]) => ({
  lost: { count: paths.length, files: paths.map((path) => ({ path, kind: "deleted" })) },
});
const revert = (scope: string, ...paths: string[]) => ({ type: "revert", scope, paths }) as unknown as Item;

it("за ход видно только то, что так и не вернулось", () => {
  expect(lostInTurn([bash({ exitCode: 0 })])).toBeNull();
  expect(lostInTurn([bash(lost("a", "b")), bash(lost("c"))])?.count).toBe(3);
  expect(lostInTurn([bash(lost("a", "b")), bash({ restored: ["a"] })])?.files.map((f) => f.path)).toEqual([
    "b",
  ]);
  expect(lostInTurn([bash(lost("a", "b")), revert("file", "b")])?.files.map((f) => f.path)).toEqual(["a"]);
  expect(lostInTurn([bash(lost("a", "b")), revert("turn", "a")])).toBeNull();
});

it("заголовок: число, вид и длинный список", () => {
  const f = (kind: string) => ({ path: "x", kind }) as never;
  expect(lostTitle({ count: 1, files: [f("deleted")] })).toBe("Удалён 1 файл");
  expect(lostTitle({ count: 11, files: [f("deleted")] })).toBe("Удалены 11 файлов");
  expect(lostTitle({ count: 2, files: [f("overwritten"), f("overwritten")] })).toBe("Затёрты 2 файла");
  expect(lostTitle({ count: 3, files: [f("deleted"), f("emptied")] })).toBe("Пропали 3 файла");
  expect(lostInTurn([bash({ lost: { count: 250, files: [f("deleted")] } })])?.count).toBe(250);
});
