import { type ComponentProps, memo, useRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Icon } from "./icons.js";
import { showError, showInfo } from "./ui.js";

/**
 * Ответ агента с заголовками, списками, таблицами и кодом. Сырой HTML из ответа не исполняется
 * (react-markdown показывает его текстом), картинки по ссылке не загружаются.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={PLUGINS}
        components={{
          a: ({ href, children }) =>
            href && /^https?:\/\//.test(href) ? (
              <a href={href} target="_blank" rel="noreferrer" title={href}>
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          img: ({ alt, src }) => <span className="muted">[картинка: {alt || String(src ?? "")}]</span>,
          table: ({ children }) => (
            <div className="md-table">
              <table>{children}</table>
            </div>
          ),
          pre: CodeBlock,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

const PLUGINS = [remarkGfm];

function CodeBlock({ children }: ComponentProps<"pre">) {
  const ref = useRef<HTMLPreElement>(null);
  const copy = () =>
    navigator.clipboard
      .writeText(ref.current?.textContent ?? "")
      .then(() => showInfo("Скопировано"), showError);
  return (
    <div className="md-code">
      <pre ref={ref}>{children}</pre>
      <button type="button" className="icon-btn" title="Скопировать" aria-label="Скопировать" onClick={copy}>
        <Icon name="copy" size={15} />
      </button>
    </div>
  );
}
