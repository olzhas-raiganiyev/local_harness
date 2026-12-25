import type { CommandResult } from "./exec.js";

const NET_ERROR =
  /could not resolve host|nodename nor servname|name resolution|getaddrinfo|ENOTFOUND|ENETUNREACH|network is unreachable|failed to connect to|(sendto|connectx?|socket|bind)\b.{0,80}operation not permitted/i;

/** Сам вызов curl или wget с адресом, а не упоминание в тексте: `grep "curl https://"` не считается. */
const FETCH_COMMAND = /(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*(?:curl|wget)\b[^\n;|]*https?:\/\//;

/**
 * Команде понадобилась сеть (P5-03). По одной ошибке «Could not resolve host» модель решает, что виноват
 * адрес, и начинает искать обход; объясняем сразу, что это песочница и что делать.
 */
export function networkNote(command: string, r: Pick<CommandResult, "output">, web: boolean): string {
  // curl -s об ошибке молчит, а `| head` прячет и код: в песочнице такая команда не срабатывает никогда
  if (!FETCH_COMMAND.test(command) && !NET_ERROR.test(r.output)) return "";
  return `\n[Сеть для команд закрыта песочницей, другой командой этого не обойти. ${
    web
      ? "Страницы читай через web_fetch, ищи через web_search."
      : "Если без интернета задачу не решить, скажи об этом пользователю."
  }]`;
}
