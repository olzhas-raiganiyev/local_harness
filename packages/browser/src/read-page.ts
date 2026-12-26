/**
 * Страница глазами человека → строки текста (P5-02, D-082). Функция уходит в страницу целиком
 * (`String(readPage)`), поэтому не должна ссылаться ни на что снаружи. Работает в изолированной
 * среде: DOM общий, а переменные и подмены самой страницы сюда не попадают.
 *
 * Элементы, с которыми можно что-то сделать, получают номер: `[Каталог](#3)`, `button "В корзину" #4`.
 * Текст, которого человек не видит (прозрачный, размером в пиксель, за краем страницы), не выводится:
 * там любят прятать инструкции для ИИ. Значения полей для пароля, карты и кода не выводятся никогда:
 * с P5-06 их заполняет человек, и страница с ними остаётся открытой.
 *
 * Зачёркнутое выводится как `~~7 100 ₸~~`: без этого старую цену не отличить от новой (BUG-053).
 *
 * Номер закреплён за элементом, пока он есть на странице: после действия соседние номера не съезжают, и
 * несколько полей можно заполнить подряд (P5-05).
 *
 * `reading` — страницу только читают (P5-03): вместо номеров у ссылок адреса, а меню, шапка, подвал
 * и боковые колонки уходят в строки `side`.
 */
export type Line = string | { frame: number; name: string } | { side: Line[] };

export interface FrameRead {
  url: string;
  title: string;
  lines: Line[];
  /** Следующий свободный номер элемента. */
  next: number;
  /** Номера элементов этого фрейма. */
  refs?: number[];
  /** Тип документа: PDF и картинки Chromium показывает сам, текста в них нет. */
  type?: string;
  /** Страница ещё не готова: грузится или показывает «Загрузка…». */
  busy: boolean;
  /** Сколько кусков текста пропущено, потому что человек их не видит. */
  hidden: number;
  /** Страница слишком велика, конец отброшен. */
  cut: boolean;
}

/** Что чтение оставляет в изолированной среде для действий (`act-page.ts`). */
export interface Kept {
  refs: Map<number, Element>;
  /** Название элемента, каким его увидела модель. */
  names: Map<number, string>;
  ids: WeakMap<Element, number>;
  frames: Element[];
  nameOf: (el: Element) => string;
  fieldName: (el: Element) => string;
  /** Поле для пароля, карты или кода: его заполняет только человек, значение модели не показываем. */
  secret: (el: Element) => boolean;
}

export function readPage(first: number, reading = false): FrameRead {
  interface Out {
    lines: Line[];
    text: string;
    /** Ставится перед следующей строкой один раз: «## », «- ». */
    prefix: string;
    indent: string;
  }
  interface Ctx {
    seen: boolean;
    /** Родитель прозрачный, сжат в точку или вынесен за край: детей тоже не видно. */
    lost: boolean;
    opacity: number;
    /** Подпись уже вошла в название поля: сам текст второй раз не нужен. */
    mute: boolean;
    pre: boolean;
    pointer: boolean;
    struck: boolean;
    depth: number;
    /** Уже внутри меню или подвала. */
    side: boolean;
  }

  const world = globalThis as unknown as { harness?: Kept };
  const kept: Kept = {
    refs: new Map(),
    names: new Map(),
    ids: world.harness?.ids ?? new WeakMap(),
    frames: [],
    nameOf: (el) => nameOf(el),
    fieldName: (el) => fieldName(el),
    secret: (el) => secret(el),
  };
  world.harness = kept;

  const MAX_CHARS = 600_000;
  const SKIP = new Set([
    "script",
    "style",
    "noscript",
    "template",
    "head",
    "canvas",
    "video",
    "audio",
    "object",
  ]);
  const ROLES = new Set(
    "button link checkbox radio switch tab menuitem menuitemcheckbox menuitemradio option treeitem textbox searchbox combobox slider spinbutton".split(
      " ",
    ),
  );
  const LOADING =
    /^(загру(зка|жаем|жается)|подождите|пожалуйста, подождите|loading|please wait)( \S+){0,3}(…|\.\.\.)$/i;

  let next = first;
  let size = 0;
  let hidden = 0;
  // «interactive» — не повод ждать: на тяжёлых сайтах реклама грузится без конца
  let busy = document.readyState === "loading";

  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  const quote = (s: string) => `"${squash(s).replace(/"/g, "'").slice(0, 200)}"`;
  const sub = (): Out => ({ lines: [], text: "", prefix: "", indent: "" });

  const flush = (o: Out, raw = false) => {
    // «~~7 100~~ ~~₸~~» → «~~7 100 ₸~~»: сумма и знак валюты часто лежат в разных элементах
    const t = raw ? o.text.trimEnd() : squash(o.text.replace(/~~(\s*)~~/g, "$1"));
    o.text = "";
    if (!t.trim()) return;
    o.lines.push(o.indent + o.prefix + t);
    o.prefix = "";
    size += t.length;
    if (LOADING.test(t)) busy = true;
  };

  /** Весь текст внутри: строки через разделитель; null — внутри фрейм, в одну строку не сложить. */
  const joined = (o: Out, sep: string): string | null => {
    flush(o);
    return o.lines.every((l) => typeof l === "string")
      ? o.lines.map((l) => squash(String(l))).join(sep)
      : null;
  };

  const plain = (el: Node): string => {
    let s = "";
    for (const c of el.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) s += (c as Text).data;
      else if (c instanceof Element && !/^(script|style|select|textarea)$/.test(c.localName))
        s += c.localName === "img" ? ` ${c.getAttribute("alt") ?? ""} ` : ` ${plain(c)} `;
    }
    return s;
  };

  const ariaName = (el: Element): string => {
    const ids = el.getAttribute("aria-labelledby")?.split(/\s+/) ?? [];
    const by = ids.map((id) => document.getElementById(id)).map((e) => (e ? plain(e) : ""));
    return squash(by.join(" ")) || squash(el.getAttribute("aria-label") ?? "");
  };

  const fieldName = (el: Element): string => {
    const labels = [...((el as HTMLInputElement).labels ?? [])].map(plain).join(" ");
    return (
      ariaName(el) ||
      squash(labels) ||
      squash(el.getAttribute("placeholder") ?? "") ||
      squash(el.getAttribute("title") ?? "") ||
      squash(el.getAttribute("name") ?? "")
    );
  };

  const secret = (el: Element): boolean => {
    if ((el as HTMLInputElement).type === "password") return true;
    const hints = `${el.getAttribute("autocomplete") ?? ""} ${el.getAttribute("name") ?? ""} ${el.id} ${fieldName(el)}`;
    return (
      /\bcc-|one-time-code|(current|new)-password/i.test(hints) ||
      /card.?(num|no\b)|\bcvv|\bcvc|\bcsc\b|номер карты|код (из|с) (смс|sms|карты)|срок действия карты|парол|пин-?код/i.test(
        hints,
      )
    );
  };

  /** Название без значения: по нему видно, что элемент всё ещё тот же. */
  const nameOf = (el: Element): string => {
    const input = el as HTMLInputElement;
    const button = el.localName === "input" && /^(button|submit|reset|image)$/.test(input.type);
    if (button) return ariaName(el) || input.value || input.alt || "";
    const role = el.getAttribute("role") ?? "";
    const field =
      /^(input|select|textarea)$/.test(el.localName) ||
      /^(textbox|searchbox|combobox|slider|spinbutton)$/.test(role) ||
      (el as HTMLElement).isContentEditable;
    return (field ? fieldName(el) : ariaName(el) || squash(plain(el)) || fieldName(el)).slice(0, 200);
  };

  const roleOf = (el: Element, style: CSSStyleDeclaration, ctx: Ctx): string | null => {
    const tag = el.localName;
    if (tag === "select") return "select";
    const role = (el.getAttribute("role") ?? "").trim().split(/\s+/)[0] ?? "";
    if (ROLES.has(role)) return role;
    if (tag === "a") return el.hasAttribute("href") ? "link" : null;
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const type = (el as HTMLInputElement).type;
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
      if (type === "range") return "slider";
      return ["checkbox", "radio", "file", "hidden"].includes(type) ? type : "textbox";
    }
    if ((el as HTMLElement).isContentEditable && !el.parentElement?.isContentEditable) return "textbox";
    // самодельная кнопка: рука вместо стрелки или обработчик прямо в разметке
    const handmade = el.hasAttribute("onclick") || (style.cursor === "pointer" && !ctx.pointer);
    if (
      !reading &&
      handmade &&
      tag !== "label" &&
      !el.querySelector("a[href],button,input,select,textarea,[role]")
    )
      return "clickable";
    return null;
  };

  const states = (el: Element): string => {
    const on = (name: string) => el.getAttribute(name) === "true";
    const s: string[] = [];
    if (el.matches(":disabled") || on("aria-disabled")) s.push("disabled");
    if (el.matches(":required") || on("aria-required")) s.push("required");
    if ((el as HTMLInputElement).readOnly === true) s.push("readonly");
    if (on("aria-selected")) s.push("selected");
    if (on("aria-pressed")) s.push("pressed");
    const open = el.localName === "summary" ? (el.parentElement as HTMLDetailsElement).open : null;
    if (open ?? on("aria-expanded")) s.push("expanded");
    else if (open === false || el.getAttribute("aria-expanded") === "false") s.push("collapsed");
    return s.length ? ` (${s.join(", ")})` : "";
  };

  const mark = (el: Element): string => {
    if (reading) return "";
    const n = kept.ids.get(el) ?? next++;
    kept.ids.set(el, n);
    kept.refs.set(n, el);
    kept.names.set(n, nameOf(el));
    return ` #${n}`;
  };

  /** Адрес ссылки для чтения: на этом же сайте — от корня, буквы вместо %D0, без меток рекламы. */
  const address = (el: Element): string => {
    const raw = (el as HTMLAnchorElement).href;
    if (/^(mailto|tel):/i.test(raw)) return raw;
    const u = typeof raw === "string" ? URL.parse(raw) : null;
    if (!u || !/^https?:$/.test(u.protocol)) return "";
    for (const k of [...u.searchParams.keys()])
      if (/^(utm_\w+|fbclid|gclid|yclid)$/.test(k)) u.searchParams.delete(k);
    if (!/^#[/!]/.test(u.hash)) u.hash = "";
    let short = u.origin === location.origin ? u.href.slice(u.origin.length) : u.href;
    if (short === location.pathname + location.search) return "";
    try {
      short = decodeURI(short);
    } catch {}
    // скобка или пробел внутри адреса оборвали бы ссылку
    short = short.replace(/[\s()<>"]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return short.length <= 300 ? short : "";
  };

  /** Доля текста, которая стоит внутри ссылок. */
  const linked = (el: Element): number => {
    const all = squash(plain(el)).length;
    const inside = [...el.querySelectorAll("a")].reduce((n, a) => n + squash(plain(a)).length, 0);
    return all ? inside / all : 0;
  };

  /** Меню, шапка, подвал, боковая колонка, баннер о куки. */
  const looksSide = (el: Element, name: string, style: CSSStyleDeclaration): boolean => {
    const tag = el.localName;
    const role = el.getAttribute("role") ?? "";
    if (/^(nav|aside|search)$/.test(tag)) return true;
    if (/^(navigation|banner|contentinfo|complementary|search|menu|menubar)$/.test(role)) return true;
    if (/^(main|article|body)$/.test(tag) || role === "main") return false;
    if (tag === "header" || tag === "footer") {
      if (el.closest("main,[role=main],article")) return false;
      return !el.querySelector("h1") || linked(el) > 0.4;
    }
    if (/cookie|consent|gdpr/i.test(name) && /fixed|sticky/.test(style.position)) return true;
    return (
      /(^|[\s_-])(nav|navbar|navigation|menu|sidebar|footer|breadcrumbs?|social|share)([\s_-]|$)/i.test(
        name,
      ) && linked(el) > 0.5
    );
  };
  const isSide = (el: Element, style: CSSStyleDeclaration): boolean => {
    const name = `${el.id} ${el.getAttribute("class") ?? ""} ${el.getAttribute("aria-label") ?? ""}`;
    if (!looksSide(el, name, style)) return false;
    // листалка страниц — часть содержания, даже если она свёрстана как меню
    const pager =
      /(^|[\s_-])(pager|paginat\w*)|страниц/i.test(name) ||
      el.querySelector("[rel~=next],[rel~=prev]") ||
      [...el.querySelectorAll("a")].filter((a) => /^\d+$/.test(squash(plain(a)))).length > 1;
    return !pager;
  };

  /** Поле, список или галочка одной строкой. */
  const control = (el: Element, role: string, target = el): string => {
    const input = el as HTMLInputElement;
    const head = (name: string) => `${name} ${quote(fieldName(el))}${mark(target)}`;
    if (
      role === "checkbox" ||
      role === "radio" ||
      role === "switch" ||
      /^menuitem(checkbox|radio)$/.test(role)
    ) {
      const checked = input.checked ?? el.getAttribute("aria-checked") === "true";
      const name = fieldName(el) || squash(plain(el));
      return `${role} ${quote(name)}${mark(target)} ${checked ? "[x]" : "[ ]"}${states(el)}`;
    }
    if (role === "select") {
      const all = [...(el as HTMLSelectElement).options];
      const now = all.filter((o) => o.selected).map((o) => squash(o.text));
      const list = all.slice(0, 40).map((o) => squash(o.text));
      const more = all.length > list.length ? `; … всего ${all.length}` : "";
      return `${head("select")} = ${quote(secret(el) && now.length ? "•••" : now.join(", "))}${states(el)} {${list.join("; ")}${more}}`;
    }
    if (role === "file") return `${head("file")}${states(el)}`;
    const type =
      el.localName === "input" && !/^(text|search|range)$/.test(input.type) ? ` ${input.type}` : "";
    // самодельное поле: у него нет value, но есть текст внутри или подпись для чтения с экрана
    const spoken = el.getAttribute("aria-valuetext") ?? el.getAttribute("aria-valuenow") ?? "";
    const value = input.value ?? (plain(el).trim() || spoken);
    const shown = value && secret(el) ? "•••" : value;
    return `${head(`${role}${type}`)} = ${quote(shown)}${states(el)}`;
  };

  const kids = (el: Element): Iterable<Node> => {
    if (el.shadowRoot) return el.shadowRoot.childNodes;
    if (el.localName === "slot") {
      const given = (el as HTMLSlotElement).assignedNodes();
      if (given.length) return given;
    }
    return el.childNodes;
  };
  const walkKids = (el: Element, o: Out, ctx: Ctx) => {
    for (const c of kids(el)) walk(c, o, ctx);
  };

  const walk = (node: Node, o: Out, ctx: Ctx): void => {
    if (size > MAX_CHARS) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const data = (node as Text).data;
      if (!data.trim()) {
        if (!ctx.pre) o.text += " ";
        else if (!data.includes("\n")) o.text += data;
        else flush(o, true);
        return;
      }
      if (!ctx.seen) hidden++;
      else if (ctx.mute) return;
      else if (ctx.pre)
        data.split("\n").forEach((part, i) => {
          if (i > 0) flush(o, true);
          o.text += part;
        });
      else if (ctx.struck) o.text += data.replace(/^(\s*)([\s\S]*?)(\s*)$/, "$1~~$2~~$3");
      else o.text += data;
      return;
    }
    if (!(node instanceof Element)) return;
    const el = node;
    const tag = el.localName;
    if (SKIP.has(tag) || el.getAttribute("aria-hidden") === "true") return;
    const style = getComputedStyle(el);
    // display: contents сам места не занимает, но дети видны
    if (style.display !== "contents" && !el.checkVisibility()) return;

    const opacity = ctx.opacity * Number(style.opacity);
    let lost = ctx.lost || opacity <= 0.05 || Number.parseFloat(style.textIndent) < -500;
    const clips = /hidden|clip/.test(style.overflow);
    if (!lost && (clips || /absolute|fixed/.test(style.position))) {
      const r = el.getBoundingClientRect();
      lost = (clips && (r.width <= 1 || r.height <= 1)) || r.right + scrollX < 0 || r.bottom + scrollY < 0;
    }
    const inner: Ctx = {
      ...ctx,
      opacity,
      lost,
      // visibility и размер шрифта дети наследуют сами и могут вернуть
      seen: !lost && style.visibility === "visible" && Number.parseFloat(style.fontSize) >= 4,
      pre: /^(pre|pre-wrap|break-spaces)$/.test(style.whiteSpace),
      pointer: style.cursor === "pointer",
      // черта родителя не проходит через inline-block и вынутые из строки элементы
      struck:
        /^(s|del|strike)$/.test(tag) ||
        style.textDecorationLine.includes("line-through") ||
        (ctx.struck &&
          !/^inline-/.test(style.display) &&
          style.float === "none" &&
          !/absolute|fixed/.test(style.position)),
    };
    if (el.getAttribute("aria-busy") === "true") busy = true;

    if (tag === "br" || tag === "hr") {
      flush(o, ctx.pre);

      return;
    }
    if (tag === "img" || tag === "svg" || el.getAttribute("role") === "img") {
      const name =
        ariaName(el) || squash(el.getAttribute("alt") ?? el.querySelector("title")?.textContent ?? "");
      if (name && inner.seen && !ctx.mute) o.text += ` [image: ${name}] `;
      return;
    }
    if (tag === "iframe" || tag === "frame") {
      const r = el.getBoundingClientRect();
      if (r.width < 10 || r.height < 10 || !inner.seen) return;
      flush(o);
      kept.frames.push(el);
      const name = squash(ariaName(el) || (el.getAttribute("title") ?? el.getAttribute("name") ?? ""));
      o.lines.push({ frame: kept.frames.length - 1, name });
      return;
    }

    if (tag === "label") {
      const field = (el as HTMLLabelElement).control as HTMLInputElement | null;
      if (field && field.type !== "hidden") {
        const alive =
          field.checkVisibility({ visibilityProperty: true }) && !field.closest("[aria-hidden=true]");
        if (alive) {
          walkKids(el, o, { ...inner, mute: true });
          return;
        }
        const role = roleOf(field, getComputedStyle(field), ctx);
        // сама галочка спрятана, а нажимают на подпись
        if (role && role !== "hidden") o.text += ` ${control(field, role, el)} `;
        return;
      }
    }

    const role = roleOf(el, style, ctx);
    if (role === "hidden") return;
    if (role && style.visibility === "visible") {
      if (
        /^(checkbox|radio|switch|menuitemcheckbox|menuitemradio|select|file)$/.test(role) ||
        tag === "input"
      ) {
        if (role === "button") {
          const b = el as HTMLInputElement;
          const name = ariaName(el) || b.value || b.alt || (b.type === "reset" ? "Сбросить" : "Отправить");
          o.text += ` button ${quote(name)}${mark(el)}${states(el)} `;
        } else o.text += ` ${control(el, role)} `;
        return;
      }
      if (/^(textbox|searchbox|combobox|slider|spinbutton)$/.test(role)) {
        o.text += ` ${control(el, role)} `;
        return;
      }
      // якорь на этой же странице: идти по нему незачем, текст и так прочитан
      const href = el.getAttribute("href") ?? "";
      if (role === "link" && href.length > 1 && href.startsWith("#")) {
        let to: Element | null = null;
        try {
          to = document.getElementById(decodeURIComponent(href.slice(1)));
        } catch {}
        if (to) {
          walkKids(el, o, inner);
          return;
        }
      }
      const content = sub();
      walkKids(el, content, { ...inner, mute: false });
      const text = joined(content, " · ");
      if (text !== null) {
        const name =
          ariaName(el) ||
          // картинка внутри кнопки — это её название, а не отдельная картинка
          text.replace(/\[image: ([^\]]*)\]/g, "$1") ||
          squash(el.getAttribute("title") ?? "") ||
          // ссылка-значок без подписи: о ней говорит хотя бы адрес; при чтении она не нужна
          (role === "link" && !reading ? squash(href.replace(/^https?:\/\/[^/]+/, "")).slice(0, 40) : "");
        // за краем страницы бывают ссылки «к содержанию»: человек их не видит
        if (!inner.seen && !text && (!name || role === "link")) return;
        if (reading && !name) return;
        if (role === "link" && reading) {
          const to = address(el);
          o.text += to ? ` [${name}](${to})` : ` ${text}`;
        } else if (role === "link") o.text += ` [${name || "без текста"}](${mark(el).trim()})`;
        else if (role !== "clickable" || (name && name.length <= 300))
          o.text += ` ${role} ${quote(name)}${mark(el)}${states(el)} `;
        else if (content.lines.length === 1) o.text += text;
        else {
          flush(o);
          o.lines.push(...content.lines.map((l) => o.indent + l));
        }
        return;
      }
      flush(o);
      o.lines.push(...content.lines);
      return;
    }

    const block = !/^(inline|contents|ruby)/.test(style.display);
    if (!block) {
      walkKids(el, o, inner);
      return;
    }
    if (/^inline-/.test(style.display)) o.text += " ";
    flush(o, ctx.pre);

    if (reading && !ctx.side && isSide(el, style)) {
      const apart = sub();
      walk(el, apart, { ...ctx, side: true });
      flush(apart);
      if (apart.lines.length) o.lines.push({ side: apart.lines });
      return;
    }

    // строка таблицы и ряд короткого меню — одной строкой
    const row = tag === "tr" || el.getAttribute("role") === "row";
    const flex = !row && style.display.endsWith("flex") && style.flexDirection.startsWith("row");
    if (row || (flex && el.childElementCount > 1 && el.childElementCount <= 12)) {
      const cells: Out[] = [];
      for (const c of kids(el)) {
        const cell = sub();
        walk(c, cell, inner);
        flush(cell);
        if (row ? c instanceof Element : cell.lines.length) cells.push(cell);
      }
      const short = cells.every((c) => c.lines.length <= 1 && typeof (c.lines[0] ?? "") === "string");
      const line = cells.map((c) => String(c.lines[0] ?? "")).join(row ? " | " : "  ");
      if (short && (row || line.length <= 200)) {
        if (/[^\s|]/.test(line)) o.text += line;
        flush(o);
      } else
        for (const l of cells.flatMap((c) => c.lines)) {
          o.lines.push(typeof l === "string" ? o.indent + o.prefix + l : l);
          o.prefix = "";
        }
      return;
    }

    const level = /^h[1-6]$/.test(tag)
      ? Number(tag[1])
      : el.getAttribute("role") === "heading"
        ? Number(el.getAttribute("aria-level") ?? 2)
        : 0;
    const before = { prefix: o.prefix, indent: o.indent };
    if (level) o.prefix += `${"#".repeat(Math.min(6, Math.max(1, level)))} `;
    else if (style.display === "list-item" || tag === "li") {
      const list = el.parentElement;
      const nth = list?.localName === "ol" ? [...list.children].indexOf(el) + 1 : 0;
      o.indent = "  ".repeat(ctx.depth);
      o.prefix = nth ? `${nth}. ` : "- ";
      inner.depth = ctx.depth + 1;
    } else if (/^(dialog|alertdialog|alert)$/.test(el.getAttribute("role") ?? "") || tag === "dialog") {
      o.lines.push(`${o.indent}${el.getAttribute("role") ?? "dialog"} ${quote(ariaName(el))}:`);
    }
    const count = o.lines.length;
    walkKids(el, o, inner);
    flush(o, inner.pre);
    // пункт или заголовок без текста: приставка не должна достаться следующей строке
    if (o.lines.length === count) o.prefix = before.prefix;
    o.indent = before.indent;
  };

  const out = sub();
  const root = document.body ?? document.documentElement;
  if (root)
    walk(root, out, {
      seen: true,
      lost: false,
      opacity: 1,
      mute: false,
      pre: false,
      pointer: false,
      struck: false,
      depth: 0,
      side: false,
    });
  flush(out);
  return {
    url: location.href,
    title: squash(document.title),
    lines: out.lines,
    // чтение могли начать заново: занятые номера второй раз не раздаём
    next: Math.max(next, ...[...kept.refs.keys()].map((n) => n + 1)),
    refs: [...kept.refs.keys()],
    busy,
    hidden,
    cut: size > MAX_CHARS,
    type: document.contentType,
  };
}
