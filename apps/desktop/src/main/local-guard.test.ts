import { describe, expect, it } from "vitest";
import { isClosed, isOwnIp } from "./local-guard.js";

const dns = (table: Record<string, string[]>) => async (host: string) => {
  const ips = table[host];
  if (!ips) throw new Error("нет имени");
  return ips;
};

describe("локальные адреса для страниц", () => {
  it("закрыты по имени, по IP и по тому, куда ведёт обычное имя", async () => {
    const lookup = dns({
      "site.test": ["93.184.216.34"],
      "rebind.test": ["93.184.216.34", "127.0.0.1"],
      "nas.example.com": ["fd00::5"],
    });
    const closed = (u: string) => isClosed(u, undefined, lookup);
    for (const u of [
      "http://localhost:1235/v1/models",
      "ws://127.0.0.1:53211/?ticket=x",
      "https://192.168.1.1/",
      "http://[::1]:3000/",
      "http://2130706433/",
      "http://rebind.test/",
      "https://nas.example.com/",
      "file:///etc/passwd",
      "не адрес",
    ])
      expect(await closed(u), u).toBe(true);
    for (const u of [
      "https://site.test/a",
      "https://1.1.1.1/",
      "data:text/html,x",
      "blob:https://a.test/1",
      "https://no-such.test/",
    ])
      expect(await closed(u), u).toBe(false);
  });

  it("открыт только названный узел вместе с портом", async () => {
    const allowed = new Set(["localhost:3000"]);
    expect(await isClosed("http://localhost:3000/a", allowed)).toBe(false);
    expect(await isClosed("ws://localhost:3000/hmr", allowed)).toBe(false);
    expect(await isClosed("http://localhost:1235/", allowed)).toBe(true);
    expect(await isClosed("http://127.0.0.1:3000/", allowed)).toBe(true);
  });

  it("свой внешний адрес и соседи по IPv6-сети — тоже локальные", () => {
    const net = (address: string) => ({ address }) as never;
    const nets = { en0: [net("203.0.113.7"), net("2001:db8:1:2:aaaa::1")] };
    expect(isOwnIp("203.0.113.7", nets)).toBe(true);
    expect(isOwnIp("2001:db8:1:2::1", nets)).toBe(true);
    expect(isOwnIp("2001:db8:1:3::1", nets)).toBe(false);
    expect(isOwnIp("203.0.113.8", nets)).toBe(false);
  });
});
