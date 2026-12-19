import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void | Promise<void>;

/** Настоящий HTTP-сервер на случайном порту для тестов (без моков fetch). */
export async function startServer(handler: Handler): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    await handler(req, body, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("нет адреса");
  return {
    url: `http://127.0.0.1:${addr.port}/v1`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

export function sse(res: ServerResponse, chunks: unknown[], done = true): void {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  if (done) res.write("data: [DONE]\n\n");
  res.end();
}
