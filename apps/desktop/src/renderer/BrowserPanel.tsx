import { type ReactNode, useEffect, useState } from "react";
import { browserBridge, onPanelEvent, type PageInfo, splitAddress } from "./browser.js";
import { Icon, Spinner } from "./icons.js";
import { ChatNews, LivePlace, SideButtons, SideFrame } from "./Side.js";
import { confirmAction, showError, showInfo } from "./ui.js";

/** Страница агента рядом с чатом (P5-06): смотреть, взять управление, вернуть, забыть всё. */
export function BrowserPanel({
  chat,
  page,
  last,
  asking,
  busy,
  full,
  tabs,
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
  tabs: ReactNode;
  onFull: () => void;
  /** Показать переписку: там вопрос или ответ. */
  onChat: () => void;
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
    <SideFrame label="Браузер агента" full={full} tabs={tabs}>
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
        <SideButtons what="браузер" full={full} onFull={onFull} onClose={onClose} />
      </header>
      {page ? <LivePlace id={chat} bridge={bridge} /> : <NoPage last={last} />}
      <ChatNews asking={asking} busy={busy} full={full} onChat={onChat} />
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
    </SideFrame>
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
