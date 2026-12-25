/**
 * Локальные адреса (P5-04, D-084): этот Mac и домашняя сеть. Там живут LM Studio, демон, роутер —
 * ни страницам, ни агенту они сами не открываются. Список один на обе стороны: демон по нему
 * спрашивает человека, приложение по нему отменяет запросы страниц.
 */

const LOCAL_NAME = /(^|\.)(localhost|local|localdomain|lan|home|internal|intranet|corp|private|home\.arpa)$/;

function ipv4(host: string): number[] | null {
  const p = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)?.slice(1).map(Number);
  return p?.every((n) => n <= 255) ? p : null;
}

function localV4([a = 0, b = 0, c = 0]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 || // групповые, служебные и 255.255.255.255
    (a === 100 && b >= 64 && b <= 127) || // общая сеть провайдера, Tailscale
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && c === 0)))
  );
}

/** Восемь групп адреса IPv6; не IPv6 — null. */
export function ipv6Groups(ip: string): number[] | null {
  let s = ip
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  // хвост в виде IPv4: ::ffff:127.0.0.1
  const tail = /:(\d+\.\d+\.\d+\.\d+)$/.exec(s)?.[1];
  if (tail) {
    const [a = 0, b = 0, c = 0, d = 0] = ipv4(tail) ?? [];
    if (!ipv4(tail)) return null;
    s = `${s.slice(0, -tail.length)}${(a * 256 + b).toString(16)}:${(c * 256 + d).toString(16)}`;
  }
  const halves = s.split("::");
  if (!s.includes(":") || halves.length > 2) return null;
  const [left = [], right = []] = halves.map((h) => (h ? h.split(":") : []));
  const gap = 8 - left.length - right.length;
  if (halves.length === 2 ? gap < 1 : gap !== 0) return null;
  const all = [...left, ...Array<string>(gap).fill("0"), ...right];
  return all.every((g) => /^[\da-f]{1,4}$/.test(g)) ? all.map((g) => Number.parseInt(g, 16)) : null;
}

function localV6(g: number[]): boolean {
  const at = (i: number) => g[i] ?? 0;
  const v4 = (i: number) => localV4([at(i) >> 8, at(i) & 255, at(i + 1) >> 8, at(i + 1) & 255]);
  if (g.slice(0, 5).every((x) => x === 0)) return at(5) === 0xffff ? v4(6) : true; // ::1, ::, ::ffff:1.2.3.4
  if (at(0) === 0x64 && at(1) === 0xff9b) return at(2) !== 0 || v4(6); // IPv4 через NAT64
  if (at(0) === 0x2002) return v4(1); // IPv4 внутри 6to4
  return (at(0) & 0xfe00) === 0xfc00 || (at(0) & 0xff80) === 0xfe80 || at(0) >= 0xff00;
}

/** IP-адрес этого Mac или домашней сети. */
export function isLocalIp(ip: string): boolean {
  const v4 = ipv4(ip);
  if (v4) return localV4(v4);
  const v6 = ipv6Groups(ip);
  return v6 !== null && localV6(v6);
}

/**
 * Локальный ли узел из `URL.hostname`: адрес или имя (`localhost`, `nas.local`, `router`). Обычное имя,
 * которое ведёт в домашнюю сеть, отсюда не видно: его проверяет приложение, когда узнаёт IP.
 */
export function isLocalHost(hostname: string): boolean {
  const h = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (ipv4(h) || h.includes(":")) return isLocalIp(h);
  return !h.includes(".") || LOCAL_NAME.test(h);
}
