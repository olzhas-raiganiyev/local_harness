"""Помощники для создания и правки документов (P4-04): то, что библиотеки сами не делают.

В bash агента: `docpy script.py`, внутри — `from docs_kit import replace_text, insert_row, ...`.
Сверка после правки: `docpy -m docs_kit diff было.docx стало.docx`.
"""
import copy
import re
import sys
import zipfile
from collections import Counter

# ───────────────────────── замена текста: docx и pptx ─────────────────────────

WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
DRAW = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
FALLBACK = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"
SPACE = "{http://www.w3.org/XML/1998/namespace}space"
SPACES = str.maketrans("\u00a0\u202f\u2009", "   ")
DOCX_PARTS = re.compile(r"/word/(document|header\d*|footer\d*|footnotes|endnotes)\.xml")
PPTX_PARTS = re.compile(r"/ppt/(slides|notesSlides)/[^/]+\.xml")


def _replace_in(root, ns, old, new):
    count = 0
    for p in root.iter(ns + "p"):
        # только свой текст: у надписи внутри абзаца есть собственные абзацы
        texts = [t for t in p.iter(ns + "t") if next(t.iterancestors(ns + "p")) is p]
        full = "".join(t.text or "" for t in texts)
        found = [m.start() for m in re.finditer(re.escape(old.translate(SPACES)), full.translate(SPACES))]
        for at in reversed(found):
            pos, end, rest = 0, at + len(old), new
            for t in texts:
                s = t.text or ""
                a, b = max(at - pos, 0), min(end - pos, len(s))
                pos += len(s)
                if a < b:  # новый текст — в первый затронутый кусок, его оформление и остаётся
                    t.text = s[:a] + rest + s[b:]
                    rest = ""
                    if ns == WORD:
                        t.set(SPACE, "preserve")
        if not any(a.tag == FALLBACK for a in p.iterancestors()):
            count += len(found)
    return count


def replace_text(doc, old, new):
    """Заменить текст во всём docx (Document) или pptx (Presentation), сохранив оформление. Возвращает число замен.

    Находит и текст, разбитый на куски, — в абзацах, таблицах, колонтитулах, сносках, надписях и заметках.
    Обычный пробел в old совпадает и с неразрывным.
    """
    if not old:
        raise ValueError("old пустой")
    from lxml import etree

    count = 0
    for part in doc.part.package.iter_parts():
        name = str(part.partname)
        ns = WORD if DOCX_PARTS.fullmatch(name) else DRAW if PPTX_PARTS.fullmatch(name) else None
        if ns is None:
            continue
        root = getattr(part, "_element", None)
        if root is not None:
            count += _replace_in(root, ns, old, new)
        else:  # сноски python-docx хранит как байты
            root = etree.fromstring(part.blob, etree.XMLParser(resolve_entities=False, no_network=True))
            if n := _replace_in(root, ns, old, new):
                part._blob = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
                count += n
    return count


# ───────────────────────── вставка строк: xlsx ─────────────────────────

CELL = re.compile(r"(\$?[A-Za-z]{1,3})?(\$?)(\d+)")


def _shift(ref, row, n):
    """A5, $A$5, A2:B9, 3:7 → с учётом вставки n строк перед row; остальное не меняется."""
    ends = ref.split(":")
    matches = [CELL.fullmatch(e) for e in ends]
    if not all(matches):
        return ref
    return ":".join(f"{m[1] or ''}{m[2]}{int(m[3]) + (n if int(m[3]) >= row else 0)}" for m in matches)


def _shift_formula(text, home, title, row, n, short):
    from openpyxl.formula import Tokenizer

    tok = Tokenizer(text)
    for t in tok.items:
        if t.type != "OPERAND" or t.subtype != "RANGE":
            continue
        sheet, mark, ref = t.value.rpartition("!")
        name = sheet[1:-1].replace("''", "'") if sheet.startswith("'") else sheet
        if (name or home).lower() != title.lower():
            continue
        last = CELL.fullmatch(ref.split(":")[-1])
        if ":" in ref and last and int(last[3]) == row - 1:
            short.append(ref)
        t.value = sheet + mark + _shift(ref, row, n)
    return tok.render()


def insert_row(ws, row, n=1):
    """Вставить n строк перед row, как Excel: формулы всей книги, объединения, таблицы и фильтры сдвигаются.

    Оформление копируется со строки выше. Сам openpyxl (ws.insert_rows) формулы не правит.
    """
    from openpyxl.formatting.formatting import ConditionalFormattingList
    from openpyxl.worksheet.cell_range import MultiCellRange
    from openpyxl.worksheet.formula import ArrayFormula

    move = lambda ref: _shift(ref, row, n)  # noqa: E731
    many = lambda refs: " ".join(move(r) for r in str(refs).split())  # noqa: E731
    merged = [str(r) for r in ws.merged_cells.ranges]
    for r in merged:
        ws.unmerge_cells(r)
    heights = {i: d for i, d in ws.row_dimensions.items() if i >= row}
    for i in heights:
        del ws.row_dimensions[i]
    ws.insert_rows(row, n)
    for i, d in heights.items():
        d.index = i + n
        ws.row_dimensions[i + n] = d
    for r in merged:
        ws.merge_cells(move(r))

    for sheet in ws.parent.worksheets:
        for line in sheet.iter_rows():
            for c in line:
                short = []
                if isinstance(c.value, ArrayFormula):
                    c.value.text = _shift_formula(c.value.text, sheet.title, ws.title, row, n, short)
                    if sheet is ws:
                        c.value.ref = move(c.value.ref)
                elif c.data_type == "f" and isinstance(c.value, str):
                    c.value = _shift_formula(c.value, sheet.title, ws.title, row, n, short)
                if sheet is ws and c.hyperlink:
                    c.hyperlink.ref = c.coordinate
                for ref in short:
                    print(f"Проверь {sheet.title}!{c.coordinate}: диапазон {ref} не включает новую строку {row}")
    for scope in (ws.parent, *ws.parent.worksheets):
        for d in scope.defined_names.values():
            if d.attr_text:
                d.attr_text = _shift_formula("=" + d.attr_text, "", ws.title, row, n, [])[1:]
    for t in ws.tables.values():
        t.ref = move(t.ref)
        if t.autoFilter:
            t.autoFilter.ref = move(t.autoFilter.ref)
    if ws.auto_filter.ref:
        ws.auto_filter.ref = move(ws.auto_filter.ref)
    for v in ws.data_validations.dataValidation:
        v.sqref = MultiCellRange(many(v.sqref))
    rules, ws.conditional_formatting = ws.conditional_formatting, ConditionalFormattingList()
    for block in rules:
        for rule in block.rules:
            rule.formula = [_shift_formula("=" + f, ws.title, ws.title, row, n, [])[1:] for f in rule.formula]
            ws.conditional_formatting.add(many(block.sqref), rule)

    if row > 1:
        for i in range(row, row + n):
            for col in range(1, ws.max_column + 1):
                ws.cell(i, col)._style = copy.copy(ws.cell(row - 1, col)._style)
            ws.row_dimensions[i].height = ws.row_dimensions[row - 1].height


# ───────────────────────── новая презентация и шрифты PDF ─────────────────────────


def new_presentation():
    """Пустая презентация 16:9: у встроенного шаблона python-pptx слайды 4:3."""
    import pptx

    deck = pptx.Presentation()
    wide = int(deck.slide_height * 16 / 9)
    k = wide / deck.slide_width
    deck.slide_width = wide
    for layout in (deck.slide_master, *deck.slide_layouts):
        for s in layout.placeholders:
            if s._element.spPr.xfrm is not None:  # у остальных положение наследуется
                s.left, s.width = int(s.left * k), int(s.width * k)
    return deck


FONTS = (
    ("/System/Library/Fonts/Supplemental/Arial{}.ttf", ("", " Bold", " Italic", " Bold Italic")),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans{}.ttf", ("", "-Bold", "-Oblique", "-BoldOblique")),
)


def pdf_font():
    """Подключить к reportlab шрифт с кириллицей и вернуть его имя; <b> и <i> в Paragraph работают."""
    import os

    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    for path, kinds in FONTS:
        if all(os.path.exists(path.format(k)) for k in kinds):
            names = ["Doc", "Doc-Bold", "Doc-Italic", "Doc-BoldItalic"]
            for name, k in zip(names, kinds):
                pdfmetrics.registerFont(TTFont(name, path.format(k)))
            pdfmetrics.registerFontFamily("Doc", *names)
            return "Doc"
    raise RuntimeError("Не нашёл шрифт с кириллицей (Arial или DejaVu Sans)")


# ───────────────────────── сверка: что изменилось и что потеряно ─────────────────────────

KINDS = {
    "media": "картинки",
    "charts": "диаграммы",
    "drawings": "рисунки",
    "embeddings": "вложенные файлы",
    "pivotTables": "сводные таблицы",
    "slicers": "срезы",
    "comments": "комментарии",
    "header": "верхние колонтитулы",
    "footer": "нижние колонтитулы",
    "footnotes": "сноски",
    "notesSlides": "заметки",
    "vbaProject": "макросы",
}


def _kinds(path):
    if path.lower().endswith(".pdf"):
        return Counter()
    with zipfile.ZipFile(path) as z:
        names = [n for n in z.namelist() if "_rels/" not in n]
    return Counter(k for n in names for k in KINDS if re.search(rf"/(threaded)?{k}\d*[/.]", n, re.I))


def diff(before, after, limit=80):
    """Разница текста двух версий и пропавшие части файла."""
    import difflib

    import read_document

    out = []
    a, b = _kinds(before), _kinds(after)
    for k, title in KINDS.items():
        if b[k] < a[k]:
            out.append(f"ПОТЕРЯНО: {title} — было {a[k]}, стало {b[k]}")
    old, new = (read_document.main(p)["text"].splitlines() for p in (before, after))
    lines = [x for x in difflib.unified_diff(old, new, lineterm="", n=0) if not x.startswith(("---", "+++", "@@"))]
    out += lines[:limit]
    if len(lines) > limit:
        out.append(f"… ещё строк: {len(lines) - limit}")
    return "\n".join(out) or "Текст не изменился, части файла на месте."


if __name__ == "__main__":
    if len(sys.argv) != 4 or sys.argv[1] != "diff":
        sys.exit("Пример: docpy -m docs_kit diff было.docx стало.docx")
    try:
        print(diff(sys.argv[2], sys.argv[3]))
    except Exception as e:
        sys.exit(f"Не удалось сравнить: {type(e).__name__}: {e}")
