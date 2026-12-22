/** Текст ошибки IPC для человека: без приставки Electron «Error invoking remote method '…': Error:». */
export function ipcErrorMessage(e: unknown): string {
  return e instanceof Error
    ? e.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, "")
    : String(e);
}
