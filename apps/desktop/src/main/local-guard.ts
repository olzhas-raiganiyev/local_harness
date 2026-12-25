import { networkInterfaces } from "node:os";
import { ipv6Groups, isLocalHost, isLocalIp } from "@harness/protocol";

/** IP-адреса имени; сеть недоступна или имени нет — ошибка. */
export type Lookup = (host: string) => Promise<string[]>;

const sameNet = (a: number[] | null, b: number[] | null) =>
  a !== null && b !== null && a.slice(0, 4).join() === b.slice(0, 4).join();

/**
 * Свой адрес этого Mac. У IPv6 домашние устройства видны из интернета под одним префиксом /64, и по
 * самому адресу не понять, что он домашний.
 */
export function isOwnIp(ip: string, nets = networkInterfaces()): boolean {
  const v6 = ipv6Groups(ip);
  return Object.values(nets)
    .flatMap((n) => n ?? [])
    .some((n) => n.address === ip || (v6 !== null && sameNet(ipv6Groups(n.address), v6)));
}

/**
 * Закрыт ли странице этот адрес (P5-04): всё, что ведёт на этот Mac или в домашнюю сеть, кроме
 * `allowed`. Обычное имя тоже может вести туда, поэтому сначала узнаём его IP — тем же способом и из
 * той же памяти, что и сам Chromium. Свою память ответов не держим: сайт может менять их нарочно.
 */
export async function isClosed(
  address: string,
  allowed: ReadonlySet<string> = new Set(),
  lookup?: Lookup,
): Promise<boolean> {
  const url = URL.parse(address);
  if (!url) return true;
  if (!/^(https?|wss?):$/.test(url.protocol)) return url.protocol === "file:"; // data:, blob: — не сеть
  if (allowed.has(url.host)) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isLocalHost(host)) return true;
  if (/^[\d.]+$/.test(host) || host.includes(":")) return isOwnIp(host);
  if (!lookup) return false;
  const ips = await lookup(host).catch(() => []); // имени нет — страница не откроется и сама
  return ips.some((ip) => isLocalIp(ip) || isOwnIp(ip));
}
