import type { Kept } from "./read-page.js";

/**
 * Действия внутри страницы (P5-05, D-085). Как и `readPage`, каждая функция уходит в изолированную
 * среду текстом и не должна ссылаться ни на что снаружи. Сами нажатия и ввод делает Chromium
 * (`Input.*`): для сайта они такие же, как у человека.
 */

export interface Field {
  name: string;
  value: string;
  /** Это то самое поле, о котором спросили. */
  self?: boolean;
}

/** Что за элемент под номером и что случится, если его нажать. */
export interface Target {
  /** Элемента больше нет. */
  gone?: boolean;
  name: string;
  /** Название в последнем снимке; другое — страница подменила элемент. */
  was: string;
  kind: "link" | "button" | "field" | "select" | "check" | "file" | "other";
  /** `type` поля: date, password… */
  type: string;
  disabled: boolean;
  /** Пароль, карта или код из СМС: такие поля заполняет только человек. */
  secret: boolean;
  /** Поле поиска: Enter в нём ищет, а не отправляет. */
  search: boolean;
  /** Страница или фрейм, где стоит элемент. */
  url: string;
  href?: string;
  /** Форма, которую отправит нажатие (у поля — клавиша Enter). */
  form?: { method: string; action: string; fields: Field[]; hidden: number };
}

export function inspectElement(ref: number): Target {
  const kept = (globalThis as unknown as { harness?: Kept }).harness;
  const el = kept?.refs.get(ref);
  const was = kept?.names.get(ref) ?? "";
  if (!kept || !el?.isConnected)
    return {
      gone: true,
      name: "",
      was,
      kind: "other",
      type: "",
      disabled: false,
      secret: false,
      search: false,
      url: location.href,
    };
  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  // нажатие на подпись или на значок внутри кнопки — это нажатие на саму кнопку
  const label = el.closest("label") as HTMLLabelElement | null;
  const real = (label?.control ??
    el.closest("a[href],button,input,select,textarea,summary") ??
    el) as HTMLInputElement;
  const tag = real.localName;
  const type = tag === "input" || tag === "button" ? real.type : "";
  const role = el.getAttribute("role") ?? "";
  const editable = (real as HTMLElement).isContentEditable;
  let kind: Target["kind"] = "other";
  if (tag === "a") kind = "link";
  else if (tag === "select") kind = "select";
  else if (type === "file") kind = "file";
  else if (type === "checkbox" || type === "radio" || /^(checkbox|radio|switch)$/.test(role)) kind = "check";
  else if (/^(submit|button|reset|image)$/.test(type) || tag === "summary" || role === "button")
    kind = "button";
  else if (tag === "input" || tag === "textarea" || editable || /^(textbox|searchbox|combobox)$/.test(role))
    kind = "field";

  const hints = `${real.getAttribute("autocomplete") ?? ""} ${real.getAttribute("name") ?? ""} ${real.id} ${kept.fieldName(real)}`;
  const secret =
    kind === "field" &&
    (type === "password" ||
      /\bcc-|one-time-code|(current|new)-password/i.test(hints) ||
      /card.?(num|no\b)|\bcvv|\bcvc|\bcsc\b|номер карты|код (из|с) (смс|sms|карты)|срок действия карты|парол|пин-?код/i.test(
        hints,
      ));

  const form = real.form ?? null;
  const submitter = /^(submit|image)$/.test(type) && form ? real : null;
  // Enter в поле отправляет форму, если в ней есть кнопка или это единственное поле
  const byEnter =
    kind === "field" &&
    tag === "input" &&
    form !== null &&
    ([...form.elements].some((e) => /^(submit|image)$/.test((e as HTMLInputElement).type)) ||
      [...form.elements].filter((e) => e.localName === "input").length === 1);
  let sent: Target["form"];
  if (form && (submitter || byEnter)) {
    const fields: Field[] = [];
    let hidden = 0;
    for (const e of form.elements) {
      const f = e as HTMLInputElement;
      const t = f.localName === "input" || f.localName === "button" ? f.type : f.localName;
      if (f.matches(":disabled") || /^(submit|image|button|reset|fieldset|output|object)$/.test(t)) continue;
      if (t === "hidden") {
        hidden++;
        continue;
      }
      if (t === "radio" && !f.checked) continue;
      let value = f.value;
      if (t === "checkbox") value = f.checked ? "да" : "нет";
      else if (t === "password") value = f.value ? "•••" : "";
      else if (t === "file") value = [...(f.files ?? [])].map((x) => x.name).join(", ");
      else if (t === "select")
        value = [...(e as unknown as HTMLSelectElement).selectedOptions]
          .map((o) => squash(o.text))
          .join(", ");
      else if (t === "radio") value = kept.fieldName(f);
      const group =
        t === "radio" ? squash(f.closest("fieldset")?.querySelector("legend")?.textContent ?? "") : "";
      fields.push({
        name: (group || kept.fieldName(f)).slice(0, 100),
        value,
        ...(f === real ? { self: true } : {}),
      });
    }
    sent = {
      method: (submitter?.getAttribute("formmethod") ?? form.getAttribute("method") ?? "get").toLowerCase(),
      action: submitter?.hasAttribute("formaction") ? submitter.formAction : form.action || location.href,
      fields,
      hidden,
    };
    // поле с именем action заслоняет адрес формы
    if (typeof sent.action !== "string")
      sent.action = new URL(form.getAttribute("action") ?? "", document.baseURI).href;
  }
  return {
    name: kept.nameOf(el),
    was,
    kind,
    type,
    disabled: real.matches(":disabled") || el.getAttribute("aria-disabled") === "true",
    secret,
    search:
      kind === "field" &&
      (type === "search" ||
        el.closest("[role=search],[role=searchbox],search") !== null ||
        /поиск|найти|іздеу|search|\bquery\b/i.test(hints)),
    url: location.href,
    ...(tag === "a" && real.hasAttribute("href")
      ? { href: String((real as unknown as HTMLAnchorElement).href) }
      : {}),
    ...(sent ? { form: sent } : {}),
  };
}

export interface Spot {
  x: number;
  y: number;
  /** Что лежит поверх элемента. */
  covered?: string;
  hidden?: boolean;
}

/** Куда нажимать: точка элемента, до которой можно дотянуться. `move` — сначала прокрутить к нему. */
export function findSpot(ref: number, move: boolean): Spot {
  const kept = (globalThis as unknown as { harness: Kept }).harness;
  const el = kept.refs.get(ref) as Element;
  if (move) el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const up = (n: Node): Node | null => n.parentNode ?? (n as ShadowRoot).host ?? null;
  const within = (n: Node | null, box: Element): boolean => {
    for (let x = n; x; x = up(x)) if (x === box) return true;
    return false;
  };
  const at = (x: number, y: number): Element | null => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const deeper = hit.shadowRoot.elementFromPoint(x, y);
      if (!deeper || deeper === hit) break;
      hit = deeper;
    }
    return hit;
  };
  const boxes = [...el.getClientRects()].filter((r) => r.width >= 1 && r.height >= 1);
  const labels = [...((el as HTMLInputElement).labels ?? [])];
  let first: { x: number; y: number; hit: Element | null } | undefined;
  for (const r of boxes)
    for (const [dx, dy] of [
      [0.5, 0.5],
      [0.2, 0.5],
      [0.8, 0.5],
      [0.5, 0.2],
      [0.5, 0.8],
    ] as const) {
      const x = r.left + r.width * dx;
      const y = r.top + r.height * dy;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      const hit = at(x, y);
      first ??= { x, y, hit };
      if (within(hit, el) || labels.some((l) => within(hit, l))) return { x, y };
    }
  if (!first) return { x: 0, y: 0, hidden: true };
  // сверху только сам родитель: нажатие достанется ему, как и у человека
  if (first.hit && within(el, first.hit)) return { x: first.x, y: first.y };
  let top: Element | null = first.hit;
  for (let x: Element | null = top; x && x !== document.body; x = x.parentElement) {
    top = x;
    if (x.matches("dialog,[role=dialog],[role=alertdialog]") || getComputedStyle(x).position === "fixed")
      break;
  }
  const text = (top?.getAttribute("aria-label") || (top as HTMLElement | null)?.innerText || "")
    .replace(/\s+/g, " ")
    .trim();
  return { x: first.x, y: first.y, covered: text.slice(0, 100) || "другой элемент" };
}

/** Точка фрейма → точка страницы, на которой он стоит. */
export function throughFrame(index: number, x: number, y: number): Spot {
  const el = (globalThis as unknown as { harness: Kept }).harness.frames[index];
  if (!el?.isConnected) return { x, y, hidden: true };
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  const px = r.left + el.clientLeft + Number.parseFloat(s.paddingLeft) + x;
  const py = r.top + el.clientTop + Number.parseFloat(s.paddingTop) + y;
  if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) return { x: px, y: py, hidden: true };
  let hit = document.elementFromPoint(px, py);
  while (hit?.shadowRoot && hit !== el) {
    const deeper = hit.shadowRoot.elementFromPoint(px, py);
    if (!deeper || deeper === hit) break;
    hit = deeper;
  }
  return hit === el ? { x: px, y: py } : { x: px, y: py, covered: "содержимое страницы над фреймом" };
}

/** Показать фрейм на странице, если до него не долистали. */
export function showFrame(index: number): void {
  const el = (globalThis as unknown as { harness: Kept }).harness.frames[index];
  el?.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
}

/**
 * Ссылка или форма, которая открылась бы в новом окне, откроется в этой же вкладке: новых окон у
 * агента нет.
 */
export function stayHere(ref: number): void {
  const el = (globalThis as unknown as { harness: Kept }).harness.refs.get(ref);
  const base = document.querySelector("base[target]")?.getAttribute("target") ?? "";
  const away = (t: string) => t !== "" && !/^_(self|top|parent)$/i.test(t) && !(t in window);
  const link = el?.closest("a[href],area[href]");
  if (link && away(link.getAttribute("target") || base)) link.setAttribute("target", "_self");
  const button = (el?.closest("button,input") ?? null) as HTMLInputElement | null;
  if (button && away(button.getAttribute("formtarget") ?? "")) button.setAttribute("formtarget", "_self");
  const form = button?.form;
  if (form && away(form.getAttribute("target") || base)) form.setAttribute("target", "_self");
}

/**
 * Подготовить поле к вводу. `insert` — фокус поставлен, старый текст выделен, дальше печатает Chromium;
 * `done` — значение уже стоит (дата, ползунок); иначе — почему нельзя.
 */
export function prepareField(ref: number, text: string): "insert" | "done" | { error: string } {
  const kept = (globalThis as unknown as { harness: Kept }).harness;
  const el = kept.refs.get(ref) as HTMLElement;
  const label = el.closest("label") as HTMLLabelElement | null;
  const inner = el.querySelector<HTMLElement>("input,textarea,[contenteditable=''],[contenteditable=true]");
  const field = ((label?.control as HTMLElement | null) ??
    (/^(input|textarea|select|button)$/.test(el.localName) || el.isContentEditable
      ? el
      : (inner ?? el))) as HTMLInputElement;
  const type = field.localName === "input" ? field.type : field.localName;
  if (type === "select") return { error: "Это список: используй select" };
  if (/^(checkbox|radio)$/.test(type)) return { error: "Это галочка или переключатель: используй click" };
  if (type === "file") return { error: "Файлы на сайты агент не отправляет" };
  if (/^(button|submit|reset|image)$/.test(type)) return { error: "Это кнопка: используй click" };
  if (field.matches(":disabled") || field.readOnly === true) return { error: "Поле только для чтения" };
  const FORMATS: Record<string, string> = {
    date: "ГГГГ-ММ-ДД",
    time: "ЧЧ:ММ",
    month: "ГГГГ-ММ",
    week: "ГГГГ-Wнн",
    "datetime-local": "ГГГГ-ММ-ДДTЧЧ:ММ",
    color: "#rrggbb",
    range: "число",
  };
  const format = FORMATS[type];
  if (format) {
    const old = field.value;
    field.focus();
    field.value = text;
    if (text && field.value !== text) {
      const now = field.value;
      field.value = old;
      return {
        error: `Поле не приняло «${text.slice(0, 50)}»: нужен формат ${format}${now && now !== old ? `, ближайшее значение ${now}` : ""}`,
      };
    }
    field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    return "done";
  }
  if (field.localName === "input" || field.localName === "textarea") {
    field.focus();
    field.select();
  } else if (field.isContentEditable) {
    field.focus();
    getSelection()?.selectAllChildren(field);
  } else return { error: "Сюда нельзя ввести текст: попробуй click" };
  if (!text) document.execCommand("delete");
  return text ? "insert" : "done";
}

/** Что сейчас в поле. */
export function fieldValue(ref: number): string {
  const el = (globalThis as unknown as { harness: Kept }).harness.refs.get(ref) as
    | HTMLInputElement
    | undefined;
  const label = el?.closest("label") as HTMLLabelElement | null | undefined;
  const field = (label?.control ?? el) as HTMLInputElement | undefined;
  const inner = field?.querySelector<HTMLInputElement>("input,textarea");
  return String(field?.value ?? inner?.value ?? field?.innerText ?? "");
}

/** Выбрать пункт списка по тексту или значению. */
export function chooseOption(ref: number, wanted: string): { chosen: string } | { error: string } {
  const el = (globalThis as unknown as { harness: Kept }).harness.refs.get(ref) as Element;
  const label = el.closest("label") as HTMLLabelElement | null;
  const list = (label?.control ?? el) as unknown as HTMLSelectElement;
  if (list.localName !== "select")
    return { error: "Это не обычный список: открой его через click и нажми нужный пункт" };
  const plain = (s: string) =>
    s.normalize("NFC").toLowerCase().replaceAll("ё", "е").replace(/\s+/g, " ").trim();
  const all = [...list.options];
  const same = all.filter((o) => plain(o.text) === plain(wanted) || o.value === wanted);
  const like = all.filter((o) => plain(wanted) && plain(o.text).includes(plain(wanted)));
  const found = same[0] ?? (like.length === 1 ? like[0] : undefined);
  if (!found)
    return {
      error: `Нет пункта «${wanted.slice(0, 80)}». Есть: ${all
        .slice(0, 40)
        .map((o) => plain(o.text) && o.text.replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .join("; ")}`,
    };
  if (found.disabled) return { error: `Пункт «${found.text.trim()}» недоступен` };
  list.focus();
  if (list.multiple) found.selected = true;
  else list.value = found.value;
  // у пунктов бывают одинаковые значения
  if (!found.selected) found.selected = true;
  list.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  list.dispatchEvent(new Event("change", { bubbles: true }));
  return { chosen: found.text.replace(/\s+/g, " ").trim() };
}

/** Прокрутить до конца: длинные ленты подгружают продолжение. false — прокручивать нечего. */
export function scrollDown(): boolean {
  const root = document.scrollingElement ?? document.documentElement;
  const can = (e: Element) => e.scrollHeight > e.clientHeight + 4;
  const box = can(root)
    ? root
    : [...document.querySelectorAll("*")]
        .filter((e) => can(e) && /auto|scroll/.test(getComputedStyle(e).overflowY))
        .sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0];
  if (!box) return false;
  const was = box.scrollTop;
  box.scrollTo({ top: box.scrollHeight, behavior: "instant" });
  return box.scrollTop !== was;
}
