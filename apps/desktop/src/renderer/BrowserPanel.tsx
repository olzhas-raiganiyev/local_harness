import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Box, browserBridge, onPanelEvent, overlap, type PageInfo, splitAddress } from "./browser.js";
import { Icon, Spinner } from "./icons.js";
import { confirmAction, showError, showInfo } from "./ui.js";

/** Страница агента рядом с чатом (P5-06): смотреть, взять управление, вернуть, забыть всё. */
export function BrowserPanel({
  chat,
  page,
  last,
  asking,
  onClose,
}: {
  chat: string;
  page: PageInfo | undefined;
  /** Последняя закрытая страница этого чата. */
  last: string | undefined;
  /** Агент ждёт ответа в чате. */
  asking: boolean;
  onClose: () => void;
}) {
  const bridge = browserBridge();
  const [nudged, setNudged] = useState(0);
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
  return (
    <aside className="browser" aria-label="Браузер агента">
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
        <button type="button" className="icon-btn" aria-label="Закрыть панель" onClick={onClose}>
          <Icon name="x" />
        </button>
      </header>
      {page ? <PagePlace chat={chat} /> : <NoPage last={last} />}
      {page && asking ? (
        <div className="browser-ask">
          Агент ждёт ответа в чате.
          <button type="button" className="text-btn strong" onClick={onClose}>
            К вопросу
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
