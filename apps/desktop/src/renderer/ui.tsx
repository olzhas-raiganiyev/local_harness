import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Icon } from "./icons.js";

/** Общие части окна: меню, подтверждения и сообщения вместо системных window.confirm/alert. */

// ───── подтверждения и сообщения ─────

interface Confirm {
  title: string;
  text?: string;
  ok: string;
  /** Действие, которое удаляет данные. */
  danger?: boolean;
}
interface Toast {
  id: number;
  text: string;
  kind: "error" | "info";
  action?: ToastAction | undefined;
}
interface ToastAction {
  label: string;
  run: () => void;
}
interface Overlay {
  confirm: (Confirm & { answer: (ok: boolean) => void }) | null;
  toasts: Toast[];
}

let overlay: Overlay = { confirm: null, toasts: [] };
let nextToast = 1;
const listeners = new Set<() => void>();
const setOverlay = (patch: Partial<Overlay>) => {
  overlay = { ...overlay, ...patch };
  for (const l of listeners) l();
};

/** Вопрос с двумя кнопками; Esc и клик мимо — отказ. */
export function confirmAction(c: Confirm): Promise<boolean> {
  overlay.confirm?.answer(false);
  return new Promise((resolve) => {
    setOverlay({
      confirm: {
        ...c,
        answer: (ok) => {
          setOverlay({ confirm: null });
          resolve(ok);
        },
      },
    });
  });
}

const closeToast = (id: number) => setOverlay({ toasts: overlay.toasts.filter((t) => t.id !== id) });

function toast(text: string, kind: Toast["kind"], ms: number, action?: ToastAction): void {
  const id = nextToast++;
  setOverlay({
    toasts: [...overlay.toasts.filter((t) => t.text !== text), { id, text, kind, action }].slice(-3),
  });
  setTimeout(() => closeToast(id), ms);
}
export const showError = (e: unknown) => {
  toast(e instanceof Error ? e.message : String(e), "error", 12_000);
  // то, что человек увидел, должно остаться и в журнале
  window.dispatchEvent(new CustomEvent("harness:error", { detail: e }));
};
export const showInfo = (text: string) => toast(text, "info", 4000);
/** Новость, на которую можно перейти: висит дольше обычной. */
export const showNews = (text: string, action?: ToastAction) => toast(text, "info", 12_000, action);
export const copyText = (text: string) =>
  void navigator.clipboard.writeText(text).then(() => showInfo("Скопировано"), showError);

/** Поле растёт вместе с текстом. */
export function useAutoHeight(area: RefObject<HTMLTextAreaElement | null>, text: string): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: высота зависит от текста
  useLayoutEffect(() => {
    const a = area.current;
    if (!a) return;
    a.style.height = "auto";
    a.style.height = `${a.scrollHeight}px`;
  }, [area, text]);
}

export function Overlays() {
  const o = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => overlay,
  );
  const c = o.confirm;
  return (
    <>
      {c ? (
        <Dialog label={c.title} onClose={() => c.answer(false)}>
          <h2>{c.title}</h2>
          {c.text ? <p>{c.text}</p> : null}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => c.answer(false)}>
              Отмена
            </button>
            <button
              type="button"
              className={`btn ${c.danger ? "btn-danger" : "btn-primary"}`}
              onClick={() => c.answer(true)}
            >
              {c.ok}
            </button>
          </div>
        </Dialog>
      ) : null}
      <div className="toasts">
        {o.toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
            <span>{t.text}</span>
            {t.action ? (
              <button
                type="button"
                className="text-btn strong"
                onClick={() => {
                  closeToast(t.id);
                  t.action?.run();
                }}
              >
                {t.action.label}
              </button>
            ) : null}
            <button type="button" className="icon-btn" aria-label="Закрыть" onClick={() => closeToast(t.id)}>
              <Icon name="x" size={14} />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

export function Dialog({
  label,
  className = "",
  onClose,
  children,
}: {
  label: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: с клавиатуры окно закрывает Esc (событие cancel)
    <dialog
      ref={ref}
      className={`dialog ${className}`}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}

// ───── меню ─────

export interface MenuItem {
  key: string;
  label: string;
  hint?: string;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/** Кнопка со списком: стрелки, Enter, Esc, клик мимо. */
export function Menu({
  className,
  label,
  title,
  items,
  align = "left",
  up = false,
  disabled = false,
  onOpen,
  children,
}: {
  className: string;
  /** Имя кнопки для экранного диктора, если в ней только значок. */
  label?: string;
  title?: string;
  items: MenuItem[];
  align?: "left" | "right";
  up?: boolean;
  disabled?: boolean;
  /** Список открывают: можно обновить то, что в нём. */
  onOpen?: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [open]);
  const close = () => {
    setOpen(false);
    root.current?.querySelector("button")?.focus();
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if (!open) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      e.preventDefault();
      const all = [...(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(at + step + all.length) % all.length]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") setOpen(false);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: клавиши ловит обёртка, действия — на кнопках внутри
    <div className="menu-root" ref={root} onKeyDown={onKey}>
      <button
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        {...(label ? { "aria-label": label } : {})}
        {...(title ? { title } : {})}
        disabled={disabled}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {children}
      </button>
      {open ? (
        <div className={`menu menu-${align}${up ? " menu-up" : ""}`} role="menu" ref={list}>
          {items.map((i) => (
            <button
              key={i.key}
              type="button"
              role="menuitem"
              className={`menu-item${i.danger ? " danger" : ""}`}
              disabled={Boolean(i.disabled)}
              onClick={() => {
                close();
                i.onSelect();
              }}
            >
              <span className="menu-text">
                <span>{i.label}</span>
                {i.hint ? <span className="menu-hint">{i.hint}</span> : null}
              </span>
              {i.checked ? <Icon name="check" size={15} width={1.8} /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Открыто ли поверх окна что-то со своими Enter и Esc. */
export const overlayOpen = () => Boolean(document.querySelector("dialog[open], .menu"));

/** Текущее время, пока оно нужно на экране. */
export function useNow(active: boolean, every = 1000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [active, every]);
  return now;
}
