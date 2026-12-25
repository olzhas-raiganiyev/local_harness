import { describe, expect, it } from "vitest";
import { ipv6Groups, isLocalHost, isLocalIp } from "./index.js";

describe("локальные адреса", () => {
  it("этот Mac и домашняя сеть", () => {
    for (const h of [
      "localhost",
      "LOCALHOST.",
      "app.localhost",
      "router",
      "nas.local",
      "printer.lan",
      "gw.home.arpa",
      "127.0.0.1",
      "127.8.8.8",
      "0.0.0.0",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.100.1.1",
      "224.0.0.1",
      "255.255.255.255",
      "[::1]",
      "[::]",
      "[::ffff:7f00:1]",
      "::ffff:192.168.0.1",
      "[64:ff9b::a00:1]",
      "[2002:c0a8:1::1]",
      "[fd12:3456::1]",
      "[fe80::1%en0]",
      "[ff02::fb]",
      "",
    ])
      expect(isLocalHost(h), h).toBe(true);
  });

  it("обычные сайты", () => {
    for (const h of [
      "example.com",
      "firma.test",
      "localhost.example.com",
      "home.kz",
      "xn--80a.xn--p1ai",
      "1.1.1.1",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.0.1",
      "100.63.0.1",
      "[2a00:1450::200e]",
      "[::ffff:808:808]",
      "[64:ff9b::808:808]",
    ])
      expect(isLocalHost(h), h).toBe(false);
  });

  it("хитрые записи адреса приводит к обычным сам URL", () => {
    for (const u of ["http://2130706433/", "http://0x7f.1/", "http://017700000001/", "http://127.1/"])
      expect(isLocalHost(new URL(u).hostname), u).toBe(true);
  });

  it("разбор IPv6; не адрес — null", () => {
    expect(ipv6Groups("2001:db8::1")).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
    for (const bad of [
      "1.2.3.4",
      "a.test",
      "1:2:3",
      "1::2::3",
      "::ffff:1.2.3.999",
      "1:2:3:4:5:6:7:8:9",
      "g::1",
    ])
      expect(ipv6Groups(bad), bad).toBeNull();
    expect(isLocalIp("не адрес")).toBe(false);
  });
});
