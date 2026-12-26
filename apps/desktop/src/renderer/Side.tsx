import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Box, overlap } from "./browser.js";
import { Icon, type IconName } from "./icons.js";
import { showError } from "./ui.js";

/** Панель рядом с чатом: рамка, ширина, вкладки. Внутри — браузер агента (P5-06) или документ (U-04). */

const WIDTH_KEY = "harness.browser.width";
const NARROWEST = 360;
/** Сколько всегда остаётся переписке вместе с границей и полем у края; в узком окне панель лежит поверх неё. */
const CHAT = 364;
export const NARROW = "(max-width: 1040px)";

export function SideFrame({
  label,
  full,
  tabs,
  children,
}: {
  label: string;
  /** Панель занимает место переписки. */
  full: boolean;
  tabs: ReactNode;
  children: ReactNode;
}) {
  const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || null);
  const style = width ? ({ "--browser-width": `${width}px` } as CSSProperties) : undefined;
  return (
    <>
      {full ? null : <Grip width={width} onWidth={setWidth} style={style} />}
      <aside className={width ? "browser sized" : "browser"} style={style} aria-label={label}>
        {tabs}
        {children}
      </aside>
    </>
  );
}

/** «На весь чат» и «Закрыть панель» — в конце шапки. */
export function SideButtons({
  what,
  full,
  onFull,
  onClose,
}: {
  /** Что в панели, в винительном падеже: «браузер». */
  what: string;
  full: boolean;
  onFull: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <button
        type="button"
        className="icon-btn"
        aria-label={full ? "Вернуть чат" : "На весь чат"}
        title={full ? "Вернуть чат на место" : `Развернуть ${what} на место чата`}
        onClick={onFull}
      >
        <Icon name={full ? "shrink" : "expand"} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Закрыть панель"
        title="Закрыть панель"
        onClick={onClose}
      >
        <Icon name="x" />
      </button>
    </>
  );
}

/** Агент ждёт или закончил, а переписки не видно. */
export function ChatNews({
  asking,
  busy,
  full,
  onChat,
}: {
  /** Агент ждёт ответа в чате. */
  asking: boolean;
  /** Агент работает. */
  busy: boolean;
  full: boolean;
  /** Показать переписку: там вопрос или ответ. */
  onChat: () => void;
}) {
  // агент закончил, пока переписки не видно
  const [worked, setWorked] = useState(false);
  useEffect(() => {
    if (!full) setWorked(false);
    else if (busy) setWorked(true);
  }, [full, busy]);
  const news = asking
    ? { text: "Агент ждёт ответа в чате.", go: "К вопросу" }
    : full && worked && !busy
      ? { text: "Агент закончил, ответ — в чате.", go: "К ответу" }
      : null;
  return news ? (
    <div className={full ? "browser-ask shown" : "browser-ask"}>
      {news.text}
      <button type="button" className="text-btn strong" onClick={onChat}>
        {news.go}
      </button>
    </div>
  ) : null;
}

export interface SideTab {
  key: string;
  icon: IconName;
  name: string;
  title: string;
  on: boolean;
  onSelect: () => void;
  onClose?: () => void;
}

/** Вкладки панели: «Изменения», «Браузер» и документы. */
export function SideTabs({ tabs }: { tabs: SideTab[] }) {
  const row = useRef<HTMLDivElement>(null);
  const on = tabs.find((t) => t.on)?.key;
  // biome-ignore lint/correctness/useExhaustiveDependencies: выбранная вкладка не должна остаться за краем
  useEffect(() => {
    row.current?.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [on]);
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const at = tabs.findIndex((t) => t.on);
    const next = (at + step + tabs.length) % tabs.length;
    tabs[next]?.onSelect();
    row.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div className="side-tabs" role="tablist" aria-label="Панель" ref={row} onKeyDown={onKey}>
      {tabs.map((t) => (
        <span key={t.key} className={t.on ? "side-tab on" : "side-tab"}>
          <button
            type="button"
            role="tab"
            aria-selected={t.on}
            tabIndex={t.on ? 0 : -1}
            title={t.title}
            onClick={t.onSelect}
            onAuxClick={(e) => e.button === 1 && t.onClose?.()}
          >
            <Icon name={t.icon} size={14} />
            <span>{t.name}</span>
          </button>
          {t.onClose ? (
            <button
              type="button"
              className="side-tab-x"
              aria-label={`Закрыть «${t.name}»`}
              onClick={t.onClose}
            >
              <Icon name="x" size={12} />
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );
}

/** Граница между перепиской и панелью: тянуть мышью или стрелками, двойной щелчок — как было. */
function Grip({
  width,
  onWidth,
  style,
}: {
  width: number | null;
  onWidth: (w: number | null) => void;
  style: CSSProperties | undefined;
}) {
  const grip = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const now = () => grip.current?.nextElementSibling?.getBoundingClientRect().width ?? NARROWEST;
  const fit = (w: number) => {
    const all = grip.current?.parentElement?.clientWidth ?? Number.POSITIVE_INFINITY;
    const rest = window.matchMedia(NARROW).matches ? 24 : CHAT;
    return Math.round(Math.max(NARROWEST, Math.min(all - rest, w)));
  };
  const save = (w: number | null) => {
    onWidth(w);
    if (w) localStorage.setItem(WIDTH_KEY, String(w));
    else localStorage.removeItem(WIDTH_KEY);
  };
  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    const el = e.currentTarget;
    const from = { x: e.clientX, width: now() };
    let last: number | null = null;
    // нажатие на живую страницу рядом не должно забрать движение себе
    el.setPointerCapture(e.pointerId);
    setDragging(true);
    const move = (ev: globalThis.PointerEvent) => {
      last = fit(from.width + from.x - ev.clientX);
      onWidth(last);
    };
    const end = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("lostpointercapture", end);
      setDragging(false);
      if (last) save(last);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("lostpointercapture", end);
  };
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: 32, ArrowRight: -32 }[e.key];
    if (!step) return;
    e.preventDefault();
    save(fit(now() + step));
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: hr не бывает подвижной границей
    <div
      ref={grip}
      className={dragging ? "browser-grip dragging" : "browser-grip"}
      style={style}
      role="separator"
      aria-orientation="vertical"
      aria-label="Ширина панели"
      aria-valuenow={width ?? undefined}
      aria-valuemin={NARROWEST}
      tabIndex={0}
      title="Потяни, чтобы изменить ширину. Двойной щелчок — как было"
      onPointerDown={start}
      onDoubleClick={() => save(null)}
      onKeyDown={onKey}
    />
  );
}

/**
 * Место под живую страницу. Она рисуется поверх окна, поэтому под меню и вопросами её убираем, а сюда
 * ставим снимок.
 */
export function LivePlace({
  id,
  bridge,
}: {
  id: string;
  bridge: { place(id: string, box: Box | null): void; cover(id: string): Promise<string | null> } | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [still, setStill] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !bridge) return;
    let now = "";
    let covered = false;
    const place = () => {
      const r = el.getBoundingClientRect();
      const box: Box = { x: r.x, y: r.y, width: r.width, height: r.height };
      const above = [...document.querySelectorAll("dialog[open], .menu, .toast")].some(
        (o) => o.localName === "dialog" || overlap(box, o.getBoundingClientRect()),
      );
      if (above) {
        if (covered) return;
        covered = true;
        now = "";
        void bridge.cover(id).then((image) => covered && setStill(image), showError);
        return;
      }
      const key = JSON.stringify(box);
      if (key === now || box.width < 1 || box.height < 1) return;
      now = key;
      bridge.place(id, box);
      if (covered) setStill(null);
      covered = false;
    };
    place();
    const size = new ResizeObserver(place);
    size.observe(el);
    size.observe(document.body);
    const over = new MutationObserver(place);
    over.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    return () => {
      size.disconnect();
      over.disconnect();
      bridge.place(id, null);
    };
  }, [id, bridge]);
  return (
    <div className="browser-page" ref={ref}>
      {still ? <img src={still} alt="" /> : null}
    </div>
  );
}
