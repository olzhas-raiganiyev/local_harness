import { noticeText, type ScheduleNotice } from "@harness/protocol";

/** То, что умеет Notification из Electron; отдельный тип — чтобы проверять без него. */
export interface SystemNotice {
  on(event: "click" | "close" | "show", cb: () => void): unknown;
  on(event: "failed", cb: (e: unknown, error: string) => void): unknown;
  show(): void;
  close(): void;
}

interface NoticesOptions {
  /** Окно перед глазами. */
  watching: () => boolean;
  make: (text: { title: string; body: string }) => SystemNotice;
  open: (threadId: string | undefined) => void;
  failed: (error: string) => void;
}

/**
 * Системные уведомления о задачах расписания (P6-02). Окно перед глазами — новость покажет оно само.
 * Уведомления одного чата не копятся: новое заменяет прежнее.
 */
export class Notices {
  private readonly o: NoticesOptions;
  /** Без ссылки уведомление соберёт сборщик мусора, и нажатие потеряется. */
  private readonly shown = new Map<string, SystemNotice>();

  constructor(o: NoticesOptions) {
    this.o = o;
  }

  take(n: ScheduleNotice): void {
    if (this.o.watching()) return;
    const key = n.threadId ?? n.scheduleId;
    this.shown.get(key)?.close();
    const box = this.o.make({ title: n.title, body: noticeText(n) });
    const forget = () => {
      if (this.shown.get(key) === box) this.shown.delete(key);
    };
    this.shown.set(key, box);
    box.on("click", () => {
      forget();
      this.o.open(n.threadId);
    });
    box.on("close", forget);
    box.on("failed", (_e, error) => {
      forget();
      this.o.failed(error);
    });
    box.show();
  }

  /** Чат открыт: уведомление о нём больше не нужно. */
  drop(threadId: string): void {
    this.shown.get(threadId)?.close();
    this.shown.delete(threadId);
  }
}
