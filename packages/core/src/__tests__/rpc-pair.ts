import type { Transport } from "@harness/protocol";
import type { ServerTransport } from "../server/rpc-server.js";

/** Пара транспортов в памяти: клиент ⇄ сервер, сообщения асинхронно (как по сети). */
export function memoryPair(): { client: Transport; server: ServerTransport; drop: () => void } {
  let toServer: (t: string) => void = () => {};
  let toClient: (t: string) => void = () => {};
  let clientClose: (r: string) => void = () => {};
  let serverClose: () => void = () => {};
  let open = true;
  const drop = () => {
    if (!open) return;
    open = false;
    clientClose("связь оборвалась");
    serverClose();
  };
  return {
    client: {
      send: (t) => open && setImmediate(() => toServer(t)),
      onMessage: (cb) => {
        toClient = cb;
      },
      onClose: (cb) => {
        clientClose = cb;
      },
      close: drop,
    },
    server: {
      send: (t) => open && setImmediate(() => toClient(t)),
      onMessage: (cb) => {
        toServer = cb;
      },
      onClose: (cb) => {
        serverClose = cb;
      },
      close: drop,
    },
    drop,
  };
}
