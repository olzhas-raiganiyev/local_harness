/** Ошибка, которую можно показать модели и человеку как есть. */
export class BrowserError extends Error {
  override readonly name = "BrowserError";
}

const NET: [RegExp, string][] = [
  [/NAME_NOT_RESOLVED|NAME_RESOLUTION/, "такого сайта нет: адрес не найден"],
  [/INTERNET_DISCONNECTED|NETWORK_CHANGED/, "нет подключения к интернету"],
  [/CERT_|SSL_/, "у сайта неверный сертификат, открывать его небезопасно"],
  [/TOO_MANY_REDIRECTS/, "сайт бесконечно перенаправляет сам на себя"],
  [/BLOCKED_BY/, "адрес закрыт правилами"],
  [/TIMED_OUT/, "сайт не ответил"],
  [/CONNECTION|TUNNEL|EMPTY_RESPONSE|ADDRESS/, "не удалось соединиться с сайтом"],
];

/** `net::ERR_…` → по-русски; код остаётся в скобках. */
export function netError(code: string): string {
  const text = NET.find(([re]) => re.test(code))?.[1];
  return text ? `${text} (${code})` : `страница не открылась (${code})`;
}

/** Адрес для чтения: буквы вместо `%D0%BA`. Пробел и скобки остаются кодом, чтобы не рвать ссылку. */
export function readableUrl(url: string): string {
  try {
    return decodeURI(url).replace(
      /[\s()<>"]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
    );
  } catch {
    return url;
  }
}

/** Адрес, который можно открыть: без схемы — https, логин и пароль в адресе запрещены. */
export function pageUrl(input: string): string {
  const raw = input.trim();
  const url = URL.parse(
    /^[a-z][a-z\d+.-]*:/i.test(raw) && !/^[^/]+:\d+(\/|$)/.test(raw) ? raw : `https://${raw}`,
  );
  if (!url || !raw) throw new BrowserError(`Это не адрес страницы: ${raw.slice(0, 200) || "(пусто)"}`);
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new BrowserError(`Открываются только адреса http и https, а это ${url.protocol}`);
  if (url.username || url.password) throw new BrowserError("Адрес с логином или паролем внутри не открываю");
  return url.href;
}
