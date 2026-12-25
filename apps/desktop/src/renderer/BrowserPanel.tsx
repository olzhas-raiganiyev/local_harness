import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Box, browserBridge, onPanelEvent, overlap, type PageInfo, splitAddress } from "./browser.js";
import { Icon, Spinner } from "./icons.js";
import { confirmAction, showError, showInfo } from "./ui.js";

const WIDTH_KEY = "harness.browser.width";
const NARROWEST = 360;
/** Сколько всегда остаётся переписке вместе с границей и полем у края; в узком окне панель лежит поверх неё. */
const CHAT = 364;
export const NARROW = "(max-width: 1040px)";

/** Страница агента рядом с чатом (P5-06): смотреть, взять управление, вернуть, забыть всё. */
export function BrowserPanel({
  chat,
  page,
  last,
  asking,
  busy,
  full,
  onFull,
  onChat,
  onClose,
}: {
  chat: string;
  page: PageInfo | undefined;
  /** Последняя закрытая страница этого чата. */
  last: string | undefined;
  /** Агент ждёт ответа в чате. */
  asking: boolean;
  /** Агент работает. */
  busy: boolean;
  /** Панель занимает место переписки. */
  full: boolean;
  onFull: () => void;
  /** Показать переписку: там вопрос или ответ. */
  onChat: () => void;
  onClose: () => void;
}) {
  const bridge = browserBridge();
  const [nudged, setNudged] = useState(0);
  const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || null);
  // агент закончил, пока переписки не видно
  const [worked, setWorked] = useState(false);
  useEffect(() => {
    if (!full) setWorked(false);
    else if (busy) setWorked(true);
  }, [full, busy]);
  useEffect(
    () =>
      onPanelEvent((e) => {
        if (e.type === "nudge" && e.chat === chat) setNudged((n) => n + 1);
      }),
    [chat],
  );
  const clear = async () => {
    const ok = await confirmAction({
      title: "Очистить данные браузера?",
      text: "Закроются страницы агента во всех чатах, пропадут входы на сайты, куки и незаконченные формы.",
      ok: "Очистить",
      danger: true,
    });
    if (ok) await bridge?.clear().then(() => showInfo("Данные браузера очищены"), showError);
  };
  const at = splitAddress(page?.url ?? "");
  const human = page?.human === true;
  const news = asking
    ? { text: "Агент ждёт ответа в чате.", go: "К вопросу" }
    : full && worked && !busy
      ? { text: "Агент закончил, ответ — в чате.", go: "К ответу" }
      : null;
  const style = width ? ({ "--browser-width": `${width}px` } as CSSProperties) : undefined;
  return (
    <>
      {full ? null : <Grip width={width} onWidth={setWidth} style={style} />}
      <aside className={width ? "browser sized" : "browser"} style={style} aria-label="Браузер агента">
        <header className="browser-head">
          <button
            type="button"
            className="icon-btn"
            aria-label="Назад"
            title={human ? "Назад" : "Назад — когда управляешь ты"}
            disabled={!human || !page?.back}
            onClick={() => bridge?.go(chat, "back")}
          >
            <Icon name="back" />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Обновить страницу"
            title={human ? "Обновить страницу" : "Обновить — когда управляешь ты"}
            disabled={!human}
            onClick={() => bridge?.go(chat, "reload")}
          >
            <Icon name="reload" />
          </button>
          <div className="browser-url" title={page ? `${page.title}\n${page.url}` : undefined}>
            {page?.loading ? <Spinner /> : <Icon name="globe" size={14} />}
            {page ? (
              <span>
                <strong>{at.host}</strong>
                {at.rest}
              </span>
            ) : (
              <span className="muted">Страница не открыта</span>
            )}
          </div>
          <button
            type="button"
            className="text-btn"
            title="Входы, куки и страницы"
            onClick={() => void clear()}
          >
            Очистить данные
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={full ? "Вернуть чат" : "На весь чат"}
            title={full ? "Вернуть чат рядом с браузером" : "Развернуть браузер на место чата"}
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
        </header>
        {page ? <PagePlace chat={chat} /> : <NoPage last={last} />}
        {news ? (
          <div className={full ? "browser-ask shown" : "browser-ask"}>
            {news.text}
            <button type="button" className="text-btn strong" onClick={onChat}>
              {news.go}
            </button>
          </div>
        ) : null}
        {page ? (
          <footer className={`browser-foot${human ? " human" : ""}`}>
            <p>
              {human ? (
                <>
                  <strong>Управляешь ты, агент ждёт.</strong> Если войдёшь на сайт, агент тоже будет в твоём
                  аккаунте, пока не очистишь данные.
                </>
              ) : (
                <>
                  <strong>Управляет агент.</strong> Можно листать. Чтобы нажать или ввести пароль, возьми
                  управление.
                </>
              )}
            </p>
            <button
              // новый ключ — анимация начинается заново
              key={nudged}
              type="button"
              className={`btn ${human ? "btn-ask" : "btn-outline"}${nudged && !human ? " nudged" : ""}`}
              onClick={() => bridge?.control(chat, !human)}
            >
              {human ? "Вернуть агенту" : "Взять управление"}
            </button>
          </footer>
        ) : null}
      </aside>
    </>
  );
}

/** Граница между перепиской и браузером: тянуть мышью или стрелками, двойной щелчок — как было. */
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
      aria-label="Ширина браузера"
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

function NoPage({ last }: { last: string | undefined }) {
  const at = last ? splitAddress(last) : undefined;
  return (
    <div className="browser-empty">
      <Icon name="globe" size={28} width={1.1} />
      <p>Здесь появится страница, когда агент откроет сайт.</p>
      {at ? (
        <p className="muted">
          Последняя: {at.host}
          {at.rest}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Место под живую страницу. Она рисуется поверх окна, поэтому под меню и вопросами её убираем, а сюда
 * ставим снимок.
 */
function PagePlace({ chat }: { chat: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [still, setStill] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const bridge = browserBridge();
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
        void bridge.cover(chat).then((image) => covered && setStill(image), showError);
        return;
      }
      const key = JSON.stringify(box);
      if (key === now || box.width < 1 || box.height < 1) return;
      now = key;
      bridge.place(chat, box);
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
      bridge.place(chat, null);
    };
  }, [chat]);
  return (
    <div className="browser-page" ref={ref}>
      {still ? <img src={still} alt="" /> : null}
    </div>
  );
}
