import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { changeDocs, type Doc, type DocText, docsBridge, matches, onDocEvent } from "./documents.js";
import { fileIconName } from "./Files.js";
import { Icon } from "./icons.js";
import { Markdown } from "./Markdown.js";
import { LivePlace, SideButtons, SideFrame } from "./Side.js";
import { confirmAction, copyText, Menu, showError } from "./ui.js";

/** Где стояла прокрутка текста: вкладку переключили и вернулись. */
const scrolls = new Map<string, number>();

/** Документ рядом с чатом (U-04). Только просмотр: меняет файл агент или своя программа. */
export function DocPanel({
  doc,
  full,
  tabs,
  news,
  onFull,
  onClose,
}: {
  doc: Doc;
  full: boolean;
  tabs: ReactNode;
  news: ReactNode;
  onFull: () => void;
  onClose: () => void;
}) {
  const bridge = docsBridge();
  const [finding, setFinding] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const svg = /\.svg$/i.test(doc.path);
  const hasCode = doc.kind === "html" || doc.kind === "markdown" || svg;
  const live = doc.kind === "pdf" || (doc.kind === "html" && !doc.code);
  const asText = doc.kind === "text" || doc.kind === "markdown" || (hasCode && doc.code);
  const stopFinding = useCallback(() => setFinding(false), []);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(live || asText) || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.code !== "KeyF") return;
      e.preventDefault();
      setFinding(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [live, asText]);
  useEffect(
    () =>
      onDocEvent((e) => {
        if (e.id !== doc.id) return;
        if (e.type === "find") setFinding(true);
        // страница может попросить открыть ссылку и сама: в адресе уехало бы то, что она прочитала
        if (e.type === "link" && !document.querySelector("dialog[open]"))
          void confirmAction({
            title: "Открыть ссылку в браузере?",
            text: e.url.length > 400 ? `${e.url.slice(0, 400)}…` : e.url,
            ok: "Открыть",
          }).then((ok) => ok && window.open(e.url));
      }),
    [doc.id],
  );
  const items = [
    ...(doc.outside
      ? [
          {
            key: "outside",
            label: "Открыть в программе",
            onSelect: () => void bridge?.outside(doc.id).then((e) => e && showError(e), showError),
          },
        ]
      : []),
    { key: "reveal", label: "Показать в Finder", onSelect: () => bridge?.reveal(doc.id) },
    { key: "path", label: "Скопировать путь", onSelect: () => copyText(doc.path) },
    ...(live ? [{ key: "reload", label: "Обновить", onSelect: () => bridge?.reload(doc.id) }] : []),
  ];
  return (
    <SideFrame label={`Документ ${doc.name}`} full={full} tabs={tabs}>
      <header className="browser-head">
        <div className="browser-url" title={doc.path}>
          <Icon name={fileIconName(doc.path)} size={14} />
          <span>
            {doc.path.split("/").at(-2)}/<strong>{doc.name}</strong>
          </span>
        </div>
        {hasCode ? (
          <button
            type="button"
            className="text-btn"
            title={doc.code ? "Показать, как выглядит" : "Показать текст файла"}
            onClick={() => changeDocs({ type: "code", id: doc.id, on: !doc.code })}
          >
            {doc.code ? "Вид" : "Код"}
          </button>
        ) : null}
        {live || asText ? (
          <button
            type="button"
            className="icon-btn"
            aria-label="Найти в документе"
            title="Найти в документе — ⌘F"
            aria-pressed={finding}
            onClick={() => setFinding(!finding)}
          >
            <Icon name="search" />
          </button>
        ) : null}
        <Menu className="icon-btn" label="Что сделать с файлом" title="Ещё" align="right" items={items}>
          <Icon name="more" />
        </Menu>
        <SideButtons what="документ" full={full} onFull={onFull} onClose={onClose} />
      </header>
      {finding ? (
        <FindBar key={live ? "live" : "text"} doc={doc} live={live} body={body} onClose={stopFinding} />
      ) : null}
      {news}
      {doc.gone ? (
        <p className="doc-bar">Файла больше нет на месте: его удалили или перенесли.</p>
      ) : doc.kind === "html" && !doc.code ? (
        <NetBar doc={doc} />
      ) : null}
      {live ? (
        <LivePlace id={doc.id} bridge={bridge} />
      ) : (
        <div className={`doc-body doc-${asText ? "text" : doc.kind}`} ref={body}>
          {asText ? <TextView doc={doc} body={body} /> : <Media doc={doc} />}
        </div>
      )}
    </SideFrame>
  );
}

/** Интернет для HTML из файла закрыт, пока человек его не откроет. */
function NetBar({ doc }: { doc: Doc }) {
  const set = (on: boolean) => {
    changeDocs({ type: "online", id: doc.id, on });
    docsBridge()?.online(doc.id, on).catch(showError);
  };
  if (doc.online)
    return (
      <p className="doc-bar">
        Этой странице открыт интернет.
        <button type="button" className="text-btn strong" onClick={() => set(false)}>
          Закрыть
        </button>
      </p>
    );
  const [first, ...rest] = doc.asked;
  if (!first) return null;
  return (
    <p className="doc-bar">
      <span title={doc.asked.join("\n")}>
        Часть страницы — из интернета ({first}
        {rest.length ? ` и ещё ${rest.length}` : ""}). Он закрыт.
      </span>
      <button type="button" className="text-btn strong" onClick={() => set(true)}>
        Разрешить
      </button>
    </p>
  );
}

function TextView({ doc, body }: { doc: Doc; body: RefObject<HTMLDivElement | null> }) {
  const [got, setGot] = useState<DocText | null | undefined>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: version — файл изменился, читаем снова
  useEffect(() => {
    let live = true;
    docsBridge()
      ?.text(doc.id)
      .then(
        (t) => live && setGot(t),
        () => live && setGot(null),
      );
    return () => {
      live = false;
    };
  }, [doc.id, doc.version]);
  const ready = got !== undefined;
  useLayoutEffect(() => {
    const el = body.current;
    if (!ready || !el) return;
    // у кода и у вида высота разная: место у каждого своё
    const key = `${doc.id}:${doc.code}`;
    el.scrollTop = scrolls.get(key) ?? 0;
    return () => void scrolls.set(key, el.scrollTop);
  }, [ready, doc.id, doc.code, body]);
  if (got === undefined) return null;
  if (got === null) return <p className="doc-note">Это не текст: показать содержимое нельзя.</p>;
  const cut = got.cut ? <p className="doc-note">Файл большой, показано только начало.</p> : null;
  if (doc.kind === "markdown" && !doc.code)
    return (
      <div className="doc-page">
        <Markdown text={got.text} />
        {cut}
      </div>
    );
  // записки читают целиком, а код — по строкам
  if (/\.(txt|log)$/i.test(doc.path))
    return (
      <div className="doc-page">
        <pre className="doc-plain">{got.text}</pre>
        {cut}
      </div>
    );
  const lines = got.text.replace(/\n$/, "").split("\n").length;
  return (
    <>
      <div className="doc-code">
        <pre aria-hidden="true">{Array.from({ length: lines }, (_, i) => i + 1).join("\n")}</pre>
        <pre>{got.text}</pre>
      </div>
      {cut}
    </>
  );
}

function Media({ doc }: { doc: Doc }) {
  const [bad, setBad] = useState(false);
  const [real, setReal] = useState(false);
  const src = `${doc.url}?v=${encodeURIComponent(doc.version)}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: файл поправили — пробуем снова
  useEffect(() => setBad(false), [src]);
  const fail = () => setBad(true);
  if (bad)
    return (
      <p className="doc-note">
        Показать не получилось: файл повреждён или записан в незнакомом виде. Можно открыть его в программе.
      </p>
    );
  if (doc.kind === "image")
    return (
      <button
        type="button"
        className={real ? "doc-picture real" : "doc-picture"}
        title={real ? "Вписать в панель" : "Показать в полном размере"}
        onClick={() => setReal(!real)}
      >
        <img src={src} alt={doc.name} onError={fail} />
      </button>
    );
  return doc.kind === "audio" ? (
    // biome-ignore lint/a11y/useMediaCaption: у файла человека субтитров нет
    <audio controls src={src} onError={fail} />
  ) : (
    // biome-ignore lint/a11y/useMediaCaption: у файла человека субтитров нет
    <video controls src={src} onError={fail} />
  );
}

/** Поиск: в PDF и HTML ищет Chromium, в тексте — сами, с подсветкой без правки разметки. */
function FindBar({
  doc,
  live,
  body,
  onClose,
}: {
  doc: Doc;
  live: boolean;
  body: RefObject<HTMLDivElement | null>;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [at, setAt] = useState({ count: 0, now: 0 });
  const input = useRef<HTMLInputElement>(null);
  const ranges = useRef<Range[]>([]);
  const { id, version } = doc;
  useEffect(() => input.current?.focus(), []);
  useEffect(
    () =>
      onDocEvent((e) => {
        if (e.id !== id) return;
        if (e.type === "found") setAt({ count: e.count, now: e.now });
        if (e.type === "find") input.current?.focus();
      }),
    [id],
  );
  const show = useCallback(
    (now: number) => {
      const range = ranges.current[now - 1];
      const el = body.current;
      CSS.highlights.set("doc-now", new Highlight(...(range ? [range] : [])));
      if (!range || !el) return;
      const [r, box] = [range.getBoundingClientRect(), el.getBoundingClientRect()];
      if (r.top < box.top || r.bottom > box.bottom) el.scrollTop += r.top - box.top - box.height / 3;
      if (r.left < box.left || r.right > box.right) el.scrollLeft += r.left - box.left - box.width / 3;
    },
    [body],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: version — файл изменился, ищем заново
  useEffect(() => {
    if (live) {
      docsBridge()?.find(id, text);
      if (!text) setAt({ count: 0, now: 0 });
      return () => docsBridge()?.find(id, "");
    }
    // даём тексту файла появиться
    const t = setTimeout(() => {
      ranges.current = body.current ? findRanges(body.current, text) : [];
      CSS.highlights.set("doc-found", new Highlight(...ranges.current));
      const now = ranges.current.length ? 1 : 0;
      setAt({ count: ranges.current.length, now });
      show(now);
    }, 60);
    return () => {
      clearTimeout(t);
      CSS.highlights.delete("doc-found");
      CSS.highlights.delete("doc-now");
    };
  }, [id, live, text, version, body, show]);
  const go = (step: 1 | -1) => {
    if (!text) return;
    if (live) return docsBridge()?.find(id, text, { next: true, back: step < 0 });
    if (!at.count) return;
    const now = ((at.now - 1 + step + at.count) % at.count) + 1;
    setAt({ ...at, now });
    show(now);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") onClose();
    else if (e.key === "Enter") go(e.shiftKey ? -1 : 1);
    else return;
    e.preventDefault();
  };
  return (
    <search className="doc-find">
      <input
        ref={input}
        value={text}
        placeholder="Найти в документе"
        aria-label="Найти в документе"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
      />
      <span className="muted" role="status">
        {text ? (at.count ? `${at.now} из ${at.count}` : "Не нашлось") : ""}
      </span>
      <button
        type="button"
        className="icon-btn"
        aria-label="Предыдущее"
        disabled={!at.count}
        onClick={() => go(-1)}
      >
        <Icon name="up" size={14} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Следующее"
        disabled={!at.count}
        onClick={() => go(1)}
      >
        <Icon name="down" size={14} />
      </button>
      <button type="button" className="icon-btn" aria-label="Закончить поиск" onClick={onClose}>
        <Icon name="x" size={14} />
      </button>
    </search>
  );
}

function findRanges(root: Node, query: string): Range[] {
  const found: Range[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (n) =>
    n.parentElement?.closest("[aria-hidden]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  );
  for (let n = walk.nextNode(); n; n = walk.nextNode())
    for (const at of matches(n.nodeValue ?? "", query)) {
      const r = document.createRange();
      r.setStart(n, at);
      r.setEnd(n, at + query.length);
      found.push(r);
    }
  return found;
}
