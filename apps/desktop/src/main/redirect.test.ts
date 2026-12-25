import { expect, it } from "vitest";
import { redirectTarget } from "./local-guard.js";

it("куда ведёт перенаправление (BUG-040)", () => {
  const to = (statusCode: number, responseHeaders?: Record<string, string[]>) =>
    redirectTarget({ url: "http://a.test/x/y", statusCode, ...(responseHeaders ? { responseHeaders } : {}) });
  expect(to(302, { Location: ["http://localhost:1235/a"] })).toBe("http://localhost:1235/a");
  expect(to(307, { location: ["//127.0.0.1/a"] })).toBe("http://127.0.0.1/a");
  expect(to(301, { LOCATION: ["../z"] })).toBe("http://a.test/z");
  // цифры другого алфавита Chromium тоже читает как адрес
  expect(to(302, { Location: ["http://１２７.0.0.1/"] })).toBe("http://127.0.0.1/");
  expect(to(302, { Location: ["http://[битый"] })).toBe("http://[битый");
  expect(to(200, { Location: ["http://localhost/"] })).toBeUndefined();
  expect(to(304)).toBeUndefined();
  expect(to(302)).toBeUndefined();
});
