import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Icon } from "./icons.js";
import {
  type Area,
  areaOf,
  type Cell,
  cellName,
  colors,
  columnName,
  content,
  fontScale,
  indexAt,
  meets,
  type Sheet,
  textWidth,
  toTsv,
} from "./sheet.js";
import { copyText } from "./ui.js";

/** Поиск внутри вкладки: сколько нашлось и показать совпадение по номеру (с 1). */
export interface Finder {
  find(text: string): number;
  show(n: number): void;
}

/** Где остановились в книге: вкладку переключили и вернулись. */
interface Place {
  sheet: string;
  top: number;
  left: number;
  from: Spot;
  to: Spot;
}
interface Spot {
  r: number;
  c: number;
}
const places = new Map<string, Place>();
const START: Spot = { r: 0, c: 0 };
/** Полоса с буквами столбцов. */
const HEAD = 26;

/** Таблица только для просмотра: рисуем лишь видимые ячейки, поэтому десятки тысяч строк не тормозят. */
export function SheetView({
  id,
  sheets,
  first,
  notes,
  finder,
}: {
  /** Документ: по нему помним место. */
  id: string;
  sheets: Sheet[];
  /** Лист, который показать сначала. */
  first: number;
  notes: ReactNode;
  finder: RefObject<Finder | null>;
}) {
  const was = places.get(id);
  const [index, setIndex] = useState(() => {
    const at = sheets.findIndex((s) => s.name === was?.sheet);
    return at >= 0 ? at : Math.min(first, sheets.length - 1);
  });
  const [from, setFrom] = useState<Spot>(was?.from ?? START);
  const [to, setTo] = useState<Spot>(was?.to ?? START);
  const [win, setWin] = useState({ top: 0, left: 0, width: 0, height: 0 });
  const [found, setFound] = useState<Array<{ s: number } & Spot>>([]);
  const box = useRef<HTMLDivElement>(null);
  const sheet = sheets[Math.min(index, sheets.length - 1)] as Sheet;
  const area = useMemo(() => areaOf(sheet, from, to), [sheet, from, to]);

  // ── размеры и прокрутка ──
  const look = useCallback(() => {
    const el = box.current;
    if (el)
      setWin({ top: el.scrollTop, left: el.scrollLeft, width: el.clientWidth, height: el.clientHeight });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: место восстанавливаем один раз
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (was) el.scrollTo(was.left, was.top);
    look();
    const size = new ResizeObserver(look);
    size.observe(el);
    return () => size.disconnect();
  }, []);
  const place = useRef<Place>(undefined);
  useEffect(() => {
    place.current = { sheet: sheet.name, top: win.top, left: win.left, from, to };
  });
  useEffect(() => () => void (place.current && places.set(id, place.current)), [id]);

  const gutter = String(sheet.rows).length * 8 + 20;
  // закреплено больше, чем помещается, — листать было бы нечего
  const pinned = (edges: number[], n: number, room: number) =>
    (edges[n] ?? 0) < room * 0.6 || !room ? n : 0;
  const top = pinned(sheet.ys, sheet.freeze.rows, win.height);
  const left = pinned(sheet.xs, sheet.freeze.columns, win.width);
  const [topSize, leftSize] = [sheet.ys[top] ?? 0, sheet.xs[left] ?? 0];
  const [width, height] = [sheet.xs.at(-1) ?? 0, sheet.ys.at(-1) ?? 0];

  const reveal = useCallback(
    ({ r, c }: Spot) => {
      const el = box.current;
      if (!el) return;
      const pull = (edges: number[], i: number, pin: number, now: number, room: number) => {
        if (i < pin) return now;
        const [a, b] = [(edges[i] ?? 0) - (edges[pin] ?? 0), (edges[i + 1] ?? 0) - (edges[pin] ?? 0)];
        const space = room - (edges[pin] ?? 0);
        return a < now ? a : b > now + space ? Math.min(a, b - space) : now;
      };
      el.scrollTo(
        pull(sheet.xs, c, left, el.scrollLeft, el.clientWidth - gutter),
        pull(sheet.ys, r, top, el.scrollTop, el.clientHeight - HEAD),
      );
    },
    [sheet, left, top, gutter],
  );

  const open = useCallback((i: number, spot = START) => {
    setIndex(i);
    setFrom(spot);
    setTo(spot);
  }, []);
  const choose = (i: number) => {
    open(i);
    box.current?.scrollTo(0, 0);
  };

  // ── поиск ──
  const wanted = useRef<Spot>(undefined);
  useImperativeHandle(finder, () => ({
    find(text) {
      const query = text.toLowerCase();
      const all: Array<{ s: number } & Spot> = [];
      // сначала лист, который перед глазами
      const order = [...sheets.keys()].sort((a, b) => Number(b === index) - Number(a === index));
      if (query)
        for (const s of order)
          sheets[s]?.cells.forEach((row, r) => {
            row?.forEach((cell, c) => {
              if (cell && all.length < 5000 && cell.text.toLowerCase().includes(query)) all.push({ s, r, c });
            });
          });
      setFound(all);
      return all.length;
    },
    show(n) {
      const hit = found[n - 1];
      if (!hit) return;
      open(hit.s, hit);
      wanted.current = hit;
    },
  }));
  useEffect(() => {
    // лист мог смениться: листаем уже по его размерам
    if (wanted.current) reveal(wanted.current);
    wanted.current = undefined;
  });
  const hits = useMemo(
    () => new Set(found.filter((h) => h.s === index).map((h) => `${h.r}:${h.c}`)),
    [found, index],
  );

  // ── выделение ──
  const spotAt = (e: PointerEvent): (Spot & { head?: "row" | "column" | "all" }) | null => {
    const el = box.current as HTMLDivElement;
    const r = el.getBoundingClientRect();
    const [x, y] = [e.clientX - r.left - gutter, e.clientY - r.top - HEAD];
    if (e.clientX - r.left > el.clientWidth || e.clientY - r.top > el.clientHeight) return null;
    const [sx, sy] = [x < leftSize ? x : x + el.scrollLeft, y < topSize ? y : y + el.scrollTop];
    if (sx > width || sy > height) return null;
    const head = x < 0 && y < 0 ? "all" : x < 0 ? "row" : y < 0 ? "column" : undefined;
    const spot = { r: indexAt(sheet.ys, Math.max(0, sy)), c: indexAt(sheet.xs, Math.max(0, sx)) };
    return head ? { ...spot, head } : spot;
  };
  const end: Spot = { r: Math.max(0, sheet.rows - 1), c: Math.max(0, sheet.columns - 1) };
  const onPointerDown = (e: PointerEvent) => {
    const at = e.button === 0 && spotAt(e);
    if (!at) return;
    const { head, ...spot } = at;
    if (!head) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setTo(spot);
      if (!e.shiftKey) setFrom(spot);
      return;
    }
    setFrom({ r: head === "row" ? spot.r : 0, c: head === "column" ? spot.c : 0 });
    setTo({ r: head === "row" ? spot.r : end.r, c: head === "column" ? spot.c : end.c });
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const at = spotAt(e);
    if (at && !at.head) setTo({ r: at.r, c: at.c });
  };
  const onKey = (e: KeyboardEvent) => {
    const step = STEPS[e.key];
    if (e.metaKey && e.code === "KeyA") {
      setFrom(START);
      setTo(end);
    } else if (step && !e.altKey && !e.ctrlKey) {
      const page = Math.max(1, Math.floor((win.height - HEAD - topSize) / 26) - 1);
      const limit = (n: number, max: number) => Math.min(max, Math.max(0, n));
      let { r, c } = to;
      const [dr, dc] = [step[0] * (step[2] ? page : 1), step[1]];
      do {
        const next = { r: limit(r + dr, end.r), c: limit(c + dc, end.c) };
        if (next.r === r && next.c === c) break;
        ({ r, c } = next);
        // ⌘ со стрелкой — до края; скрытые строки и столбцы пропускаем
      } while (e.metaKey || sheet.ys[r + 1] === sheet.ys[r] || sheet.xs[c + 1] === sheet.xs[c]);
      setTo({ r, c });
      if (!e.shiftKey) setFrom({ r, c });
      reveal({ r, c });
    } else return;
    e.preventDefault();
  };
  const copied = useRef<() => string>(() => "");
  useEffect(() => {
    copied.current = () => toTsv(sheet, area);
  });
  useEffect(() => {
    // без выделенного текста событие приходит документу, а не таблице
    const onCopy = (e: ClipboardEvent) => {
      if (document.activeElement !== box.current || !document.getSelection()?.isCollapsed) return;
      e.clipboardData?.setData("text/plain", copied.current());
      e.preventDefault();
    };
    document.addEventListener("copy", onCopy);
    return () => document.removeEventListener("copy", onCopy);
  }, []);

  // ── что рисуем ──
  const rows = span(sheet.ys, top, win.top + topSize, win.height - HEAD - topSize);
  const columns = span(sheet.xs, left, win.left + leftSize, win.width - gutter - leftSize);
  const state = { sheet, area, active: from, hits };
  const lead = sheet.cells[area.r]?.[area.c];
  const single = area.r === area.r2 && area.c === area.c2;
  const merged =
    !single &&
    sheet.merges.some(
      (m) => m.r === area.r && m.c === area.c && meets(m, area) && m.r2 === area.r2 && m.c2 === area.c2,
    );
  const name = cellName(area.r, area.c);
  return (
    <div className="sheet">
      <div className="sheet-bar">
        <span className="sheet-name">
          {single || merged ? name : `${name}:${cellName(area.r2, area.c2)}`}
        </span>
        <output className={lead?.formula ? "sheet-value mono" : "sheet-value"} aria-live="polite">
          {single || merged ? content(lead) : `${(area.r2 - area.r + 1) * (area.c2 - area.c + 1)} ячеек`}
        </output>
        <button
          type="button"
          className="icon-btn"
          aria-label="Скопировать выделенное"
          title="Скопировать выделенное — ⌘C"
          onClick={() => copyText(copied.current())}
        >
          <Icon name="copy" size={14} />
        </button>
      </div>
      {notes}
      {/* biome-ignore lint/a11y/useSemanticElements: у таблицы в DOM только видимые ячейки */}
      <div
        className="sheet-grid"
        ref={box}
        role="grid"
        aria-label={`Лист «${sheet.name}»`}
        aria-rowcount={sheet.rows}
        aria-colcount={sheet.columns}
        tabIndex={0}
        onScroll={look}
        onKeyDown={onKey}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
      >
        {sheet.rows ? (
          <div style={{ width: gutter + width, height: HEAD + height }}>
            <div className="sheet-top" style={{ height: HEAD + topSize }}>
              <div className="sheet-corner" style={{ width: gutter + leftSize }}>
                <Heads at="column" sheet={sheet} area={area} range={[0, left]} shift={gutter} />
                <Heads at="row" sheet={sheet} area={area} range={[0, top]} shift={HEAD} size={gutter} />
                <Cells {...state} rows={[0, top]} columns={[0, left]} x={gutter} y={HEAD} />
              </div>
              <div className="sheet-pane">
                <Heads at="column" sheet={sheet} area={area} range={columns} shift={-leftSize} />
                <Cells {...state} rows={[0, top]} columns={columns} x={-leftSize} y={HEAD} />
              </div>
            </div>
            <div className="sheet-rest" style={{ height: height - topSize }}>
              <div className="sheet-side" style={{ width: gutter + leftSize }}>
                <Heads at="row" sheet={sheet} area={area} range={rows} shift={-topSize} size={gutter} />
                <Cells {...state} rows={rows} columns={[0, left]} x={gutter} y={-topSize} />
              </div>
              <div className="sheet-pane">
                <Cells {...state} rows={rows} columns={columns} x={-leftSize} y={-topSize} />
              </div>
            </div>
          </div>
        ) : (
          <p className="doc-note">Лист пустой.</p>
        )}
      </div>
      {sheets.length > 1 ? (
        <div className="sheet-tabs" role="tablist" aria-label="Листы">
          {sheets.map((s, i) => (
            <button
              key={s.name}
              type="button"
              role="tab"
              aria-selected={i === index}
              className={s.hidden ? "sheet-tab hidden-sheet" : "sheet-tab"}
              title={s.hidden ? `${s.name} — в книге этот лист скрыт` : s.name}
              onClick={() => choose(i)}
            >
              {s.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const STEPS: Record<string, [rows: number, columns: number, page?: boolean]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
  PageUp: [-1, 0, true],
  PageDown: [1, 0, true],
};

type Range = [from: number, to: number];

/** Видимые строки или столбцы с небольшим запасом: `to` не входит. */
function span(edges: number[], pinned: number, start: number, room: number): Range {
  const count = edges.length - 1;
  if (count <= pinned || room <= 0) return [pinned, pinned];
  return [Math.max(pinned, indexAt(edges, start) - 2), Math.min(count, indexAt(edges, start + room) + 3)];
}

/** Буквы столбцов и номера строк. */
function Heads({
  at,
  sheet,
  area,
  range,
  shift,
  size = 0,
}: {
  at: "row" | "column";
  sheet: Sheet;
  area: Area;
  range: Range;
  shift: number;
  size?: number;
}) {
  const edges = at === "row" ? sheet.ys : sheet.xs;
  const [a, b] = at === "row" ? [area.r, area.r2] : [area.c, area.c2];
  const out: ReactNode[] = [];
  for (let i = range[0]; i < range[1]; i++) {
    const [start, length] = [(edges[i] as number) + shift, (edges[i + 1] as number) - (edges[i] as number)];
    if (!length) continue;
    const style: CSSProperties =
      at === "row"
        ? { top: start, height: length, left: 0, width: size }
        : { left: start, width: length, top: 0, height: HEAD };
    out.push(
      <div key={i} className={i >= a && i <= b ? "sheet-head on" : "sheet-head"} style={style}>
        {at === "row" ? i + 1 : columnName(i)}
      </div>,
    );
  }
  return out;
}

function Cells({
  sheet,
  area,
  active,
  hits,
  rows,
  columns,
  x,
  y,
}: {
  sheet: Sheet;
  area: Area;
  active: Spot;
  hits: Set<string>;
  rows: Range;
  columns: Range;
  /** Сдвиг этой части листа. */
  x: number;
  y: number;
}) {
  if (rows[0] >= rows[1] || columns[0] >= columns[1]) return null;
  const view = { r: rows[0], r2: rows[1] - 1, c: columns[0], c2: columns[1] - 1 };
  const merges = sheet.merges.filter((m) => meets(m, view));
  const out: ReactNode[] = [];
  const draw = (r: number, c: number, r2: number, c2: number) => {
    const cell = sheet.cells[r]?.[c];
    let last = c2;
    // длинный текст ложится поверх пустых соседей, как в Excel
    if (cell && cell.align === "left" && !cell.look.wrap && c === c2) {
      const need = textWidth(cell.text, cell.look);
      while (
        last + 1 < sheet.columns &&
        (sheet.xs[last + 1] as number) - (sheet.xs[c] as number) < need &&
        !sheet.cells[r]?.[last + 1] &&
        !merges.some((m) => meets(m, { r, r2: r, c: last + 1, c2: last + 1 }))
      )
        last++;
    }
    const [left, top] = [sheet.xs[c] as number, sheet.ys[r] as number];
    const [width, height] = [(sheet.xs[last + 1] as number) - left, (sheet.ys[r2 + 1] as number) - top];
    if (!width || !height) return;
    const picked = meets(area, { r, r2, c, c2 });
    const names = ["sheet-cell"];
    if (cell) names.push(cell.align);
    if (cell?.look.wrap) names.push("wrap");
    if (hits.has(`${r}:${c}`)) names.push("hit");
    if (picked)
      names.push(active.r >= r && active.r <= r2 && active.c >= c && active.c <= c2 ? "active" : "picked");
    out.push(
      <div
        key={`${r}:${c}`}
        className={names.join(" ")}
        style={{ left: left + x, top: top + y, width, height, ...(cell ? face(cell) : {}) }}
      >
        {cell?.text}
      </div>,
    );
  };
  for (let r = rows[0]; r < rows[1]; r++)
    for (let c = columns[0]; c < columns[1]; c++)
      if (!merges.some((m) => r >= m.r && r <= m.r2 && c >= m.c && c <= m.c2)) draw(r, c, r, c);
  for (const m of merges) draw(m.r, m.c, m.r2, m.c2);
  return out;
}

function face({ look }: Cell): CSSProperties {
  const scale = fontScale(look);
  return {
    ...colors(look),
    ...(look.bold ? { fontWeight: 600 } : {}),
    ...(look.italic ? { fontStyle: "italic" } : {}),
    ...(scale !== 1 ? { fontSize: 13 * scale } : {}),
  };
}
