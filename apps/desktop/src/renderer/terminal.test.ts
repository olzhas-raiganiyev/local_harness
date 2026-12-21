import { describe, expect, it } from "vitest";
import { type TermBridge, type TerminalEvent, TerminalManager } from "./terminal.js";

/** Подделка моста preload: open отвечает, когда тест скажет; события шлёт тест. */
function fakeBridge() {
  let emit: (ev: TerminalEvent) => void = () => {};
  const pending: Array<(r: { id: string; shell: string; cwd: string }) => void> = [];
  const calls: string[] = [];
  let seq = 0;
  const bridge: TermBridge = {
    open: (req) =>
      new Promise((resolve, reject) => {
        calls.push(`open ${req.cwd} ${req.cols}x${req.rows}`);
        if (req.cwd === "/нет")
          reject(new Error("Error invoking remote method 'harness:term:open': Error: Папки нет: /нет"));
        else pending.push(resolve);
      }),
    write: (id, data) => calls.push(`write ${id} ${data}`),
    resize: (id, c, r) => calls.push(`resize ${id} ${c}x${r}`),
    close: (id) => calls.push(`close ${id}`),
    onEvent: (cb) => {
      emit = cb;
      return () => {};
    },
  };
  const answer = (cwd = "/p") => {
    const id = `s${++seq}`;
    pending.shift()?.({ id, shell: "/bin/zsh", cwd });
    return id;
  };
  return { bridge, calls, emit: (ev: TerminalEvent) => emit(ev), answer };
}

function screen() {
  const out: string[] = [];
  return { write: (d: string) => out.push(d), text: () => out.join("") };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("терминал в рендерере (P2-10)", () => {
  it("у каждого треда свой shell; вывод и ввод не перепутываются", async () => {
    const f = fakeBridge();
    const m = new TerminalManager(f.bridge);
    const a = screen();
    const b = screen();
    const pa = m.start("A", "/a", 80, 24, a);
    const ida = f.answer("/a");
    await pa;
    const pb = m.start("B", "/b", 100, 30, b);
    const idb = f.answer("/b");
    await pb;
    f.emit({ type: "data", id: idb, data: "в B" });
    f.emit({ type: "data", id: ida, data: "в A" });
    m.input("A", "ls\r");
    m.resize("B", 120, 40);
    expect(a.text()).toBe("в A");
    expect(b.text()).toBe("в B");
    expect(f.calls).toContain(`write ${ida} ls\r`);
    expect(f.calls).toContain(`resize ${idb} 120x40`);
    expect(m.state("A")).toMatchObject({ status: "running", cwd: "/a", shell: "/bin/zsh" });
  });

  it("вывод, обогнавший ответ open, не теряется", async () => {
    const f = fakeBridge();
    const m = new TerminalManager(f.bridge);
    const s = screen();
    const p = m.start("A", "/a", 80, 24, s);
    f.emit({ type: "data", id: "s1", data: "% " });
    f.answer("/a");
    await p;
    expect(s.text()).toBe("% ");
  });

  it("повторный start при живом shell не открывает второй", async () => {
    const f = fakeBridge();
    const m = new TerminalManager(f.bridge);
    const p = m.start("A", "/a", 80, 24, screen());
    f.answer();
    await p;
    await m.start("A", "/a", 80, 24, screen());
    expect(f.calls.filter((c) => c.startsWith("open"))).toHaveLength(1);
  });

  it("exit: строка о завершении, ввод больше не уходит, перезапуск открывает новый shell", async () => {
    const f = fakeBridge();
    const m = new TerminalManager(f.bridge);
    const s = screen();
    const p = m.start("A", "/a", 80, 24, s);
    const id = f.answer();
    await p;
    f.emit({ type: "exit", id, code: 3 });
    expect(m.state("A")).toMatchObject({ status: "exited", code: 3 });
    expect(s.text()).toContain("код 3");
    m.input("A", "ls\r");
    expect(f.calls.some((c) => c.startsWith("write"))).toBe(false);
    const r = m.restart("A", "/a", 80, 24);
    const id2 = f.answer();
    await r;
    expect(id2).not.toBe(id);
    expect(m.state("A")?.status).toBe("running");
  });

  it("закрытие во время открытия: пришедший shell сразу закрывается, его события игнорируются", async () => {
    const f = fakeBridge();
    const m = new TerminalManager(f.bridge);
    const s = screen();
    const p = m.start("A", "/a", 80, 24, s);
    m.close("A");
    const id = f.answer();
    await p;
    expect(f.calls).toContain(`close ${id}`);
    f.emit({ type: "data", id, data: "мусор" });
    expect(s.text()).toBe("");
    expect(m.state("A")).toBeUndefined();
  });

  it("закрытие живого shell; ошибка открытия видна на экране без служебного префикса IPC", async () => {
    const f = fakeBridge();
    const m = new TerminalManager(f.bridge);
    const p = m.start("A", "/a", 80, 24, screen());
    const id = f.answer();
    await p;
    m.close("A");
    expect(f.calls).toContain(`close ${id}`);
    const s = screen();
    await m.start("B", "/нет", 80, 24, s);
    await flush();
    expect(m.state("B")).toMatchObject({ status: "error", error: "Папки нет: /нет" });
    expect(s.text()).toContain("Папки нет: /нет");
  });
});
