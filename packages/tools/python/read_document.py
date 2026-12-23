"""Документ → текст и картинки для read_file (P4-02, P4-03): docx, xlsx, pptx, pdf, png, jpg, heic…

Запуск: python -I -B read_document.py <файл>. Ответ — одна строка JSON:
{"text", "kind", "count", "scans"} или {"error"} с объяснением для модели; scans — строки текста, на месте
которых страница-скан. С ключом --images [страницы…] ответ — {"images": [{data, width, height, …}]}: сама
картинка или страницы PDF, уменьшенные для модели. --view <с какой> <сколько> — страницы подряд и их общее число. Процесс запускает воркер файловых
инструментов и передаёт ему свою песочницу: сети нет, писать вне рабочей папки нельзя.
"""
import base64
import io
import json
import resource
import sys
import zipfile
from datetime import date, datetime, time
from pathlib import Path

MAX_UNPACKED = 400 * 1024 * 1024
MAX_PARTS = 20_000
MAX_TEXT = 4_000_000
MAX_ROWS = 20_000
MAX_COLUMNS = 100
CPU_SECONDS = 60
MAX_SOURCE_PIXELS = 100_000_000
MAX_PIXELS = 1536 * 1088  # страница A4 — 1088×1536: мелкий текст ещё виден, ~1 600 токенов
MAX_SIDE = 4096
FEW_CHARS = 40  # меньше — на странице с рисунком текст не главный (штамп, номер страницы)


class Refused(Exception):
    """Документ не прочитать; текст видит модель."""


class Text:
    """Строки документа с общим пределом: огромный файл читается с начала, а не роняет процесс."""

    def __init__(self):
        self.lines, self.size, self.full = [], 0, False
        self.scans = {}  # номер строки (с 0) → страница, которую надо показать картинкой

    def add(self, line=""):
        if self.full:
            return
        self.size += len(line) + 1
        if self.size > MAX_TEXT:
            self.full = True
            line = "[документ слишком длинный: дальше не показано]"
        self.lines.append(line)


def squeeze(s):
    return " ".join(str(s).split())


def cell(s):
    return squeeze(s).replace("|", "\\|")


def table(out, rows):
    for i, row in enumerate(rows):
        out.add("| " + " | ".join(cell(c) for c in row) + " |")
        if i == 0:
            out.add("|" + "---|" * len(row))
    out.add()


# ───────────────────────── docx ─────────────────────────

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
FALLBACK = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"


def runs_text(node):
    """Текст абзаца вместе с принятыми правками и ссылками; удалённое не показываем, скрытое помечаем."""
    parts = []

    def walk(n, hidden=False):
        for c in n:
            if c.tag in (W + "del", W + "moveFrom", W + "pPr", W + "txbxContent", FALLBACK):
                continue
            if c.tag == W + "r":
                v = c.find(f"{W}rPr/{W}vanish")
                walk(c, v is not None and v.get(W + "val") not in ("0", "false"))
            elif c.tag == W + "t":
                parts.append((hidden, c.text or ""))
            elif c.tag in (W + "tab", W + "br", W + "cr"):
                parts.append((hidden, " "))
            elif c.tag == W + "noBreakHyphen":
                parts.append((hidden, "-"))
            elif c.tag == W + "footnoteReference":
                parts.append((hidden, f"[^{c.get(W + 'id')}]"))
            elif c.tag == W + "drawing":
                parts.append((hidden, " [картинка] "))
                walk(c, hidden)
            else:
                walk(c, hidden)

    walk(node)
    text, off = "", False
    for hidden, s in parts:
        if hidden != off:
            text += " [скрытый текст: " if hidden else "] "
            off = hidden
        text += s
    return squeeze(text + ("]" if off else ""))


def read_docx(path):
    import docx

    doc = docx.Document(path)
    names = {s.style_id: (s.name or "").lower() for s in doc.styles}
    out = Text()

    def boxes(p):
        """Надписи (текстовые блоки) внутри абзаца."""
        for box in p.iter(W + "txbxContent"):
            if not any(a.tag == FALLBACK for a in box.iterancestors()):
                blocks(box)

    def paragraph(p):
        style = p.find(f"{W}pPr/{W}pStyle")
        name = names.get(style.get(W + "val"), "") if style is not None else ""
        text = runs_text(p)
        if text:
            level = name.removeprefix("heading ")
            if name == "title":
                text = "# " + text
            elif name.startswith("heading ") and level.isdigit():
                text = "#" * min(int(level), 6) + " " + text
            elif "list" in name or p.find(f"{W}pPr/{W}numPr") is not None:
                text = "- " + text
            out.add(text)
        boxes(p)

    def blocks(parent):
        for c in parent:
            if c.tag == W + "p":
                paragraph(c)
            elif c.tag == W + "tbl":
                out.add()
                table(out, [
                    [" ".join(filter(None, (runs_text(p) for p in tc.iter(W + "p")))) for tc in tr.findall(W + "tc")]
                    for tr in c.findall(W + "tr")
                ])
            elif c.tag in (W + "sdt", W + "sdtContent", W + "ins", W + "customXml"):
                blocks(c)

    blocks(doc.element.body)

    def extra(title, texts):
        texts = [t for t in dict.fromkeys(texts) if t]
        if texts:
            out.add()
            out.add(f"[{title}]")
            for t in texts:
                out.add(t)

    def story(kind):
        for s in doc.sections:
            for part in (getattr(s, kind), getattr(s, "first_page_" + kind), getattr(s, "even_page_" + kind)):
                if not part.is_linked_to_previous:
                    yield from (runs_text(p) for p in part._element.iter(W + "p"))

    extra("Верхний колонтитул", story("header"))
    extra("Нижний колонтитул", story("footer"))
    for rel in doc.part.rels.values():
        if rel.reltype.endswith("/footnotes"):
            from lxml import etree

            safe = etree.XMLParser(resolve_entities=False, no_network=True)
            notes = etree.fromstring(rel.target_part.blob, safe).iter(W + "footnote")
            extra("Сноски", [f"[^{n.get(W + 'id')}] {t}" for n in notes if (t := runs_text(n))])
    extra("Комментарии", [f"{c.author or '?'}: {squeeze(c.text)}" for c in doc.comments])
    return out, "Word", None


# ───────────────────────── xlsx ─────────────────────────


def value(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "ИСТИНА" if v else "ЛОЖЬ"
    if isinstance(v, datetime):
        return v.date().isoformat() if v.time() == time() else v.isoformat(" ", "minutes")
    if isinstance(v, (date, time)):
        return v.isoformat()
    if isinstance(v, float):
        return repr(int(v)) if v.is_integer() and abs(v) < 1e15 else repr(round(v, 10))
    return cell(v)


def formula(f, cached):
    f = getattr(f, "text", f)  # формула массива
    shown = value(cached)
    return f"{cell(f)} → {shown}" if shown else f"{cell(f)} → (значение не сохранено)"


def read_xlsx(path):
    import openpyxl
    from openpyxl.utils import get_column_letter

    book = openpyxl.load_workbook(path, read_only=True)
    saved = openpyxl.load_workbook(path, read_only=True, data_only=True)
    out = Text()
    for ws in book.worksheets:
        cached = saved[ws.title]
        for s in (ws, cached):
            s.reset_dimensions()  # записанные в файле границы листа бывают неверны
        rows, cut = [], False
        for n, (row, old) in enumerate(zip(ws.iter_rows(), cached.iter_rows()), 1):
            if n > MAX_ROWS:
                cut = True
                break
            line = [formula(c.value, o.value) if c.data_type == "f" else value(c.value)
                    for c, o in zip(row[:MAX_COLUMNS], old)]
            cut = cut or len(row) > MAX_COLUMNS
            while line and not line[-1]:
                line.pop()
            if line:
                rows.append((row[0].row if hasattr(row[0], "row") else n, line))
        width = max((len(r) for _, r in rows), default=0)
        state = "" if ws.sheet_state == "visible" else ", скрытый"
        out.add(f"## Лист «{ws.title}»{state}")
        if rows:
            out.add("| № | " + " | ".join(get_column_letter(i + 1) for i in range(width)) + " |")
            out.add("|" + "---|" * (width + 1))
            for n, r in rows:
                out.add(f"| {n} | " + " | ".join(r + [""] * (width - len(r))) + " |")
        else:
            out.add("(пусто)")
        if cut:
            out.add(f"[показаны первые {MAX_ROWS} строк и {MAX_COLUMNS} столбцов листа]")
        out.add()
    return out, "Excel", len(book.worksheets)


# ───────────────────────── pptx ─────────────────────────


def read_pptx(path):
    import pptx
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    deck = pptx.Presentation(path)
    out = Text()

    def shape(s, title):
        if title is not None and s.shape_id == title.shape_id:
            return
        if s.shape_type == MSO_SHAPE_TYPE.GROUP:
            for x in s.shapes:
                shape(x, None)
        elif getattr(s, "has_table", False) and s.has_table:
            table(out, [[c.text for c in r.cells] for r in s.table.rows])
        elif getattr(s, "has_chart", False) and s.has_chart:
            for plot in s.chart.plots:
                names = [str(c) for c in plot.categories]
                table(out, [["[график]", *names], *[[x.name, *[value(v) for v in x.values]] for x in plot.series]])
        elif s.has_text_frame:
            for p in s.text_frame.paragraphs:
                if t := squeeze(p.text):
                    out.add("  " * p.level + "- " + t)
        elif s.shape_type == MSO_SHAPE_TYPE.PICTURE:
            out.add(f"[картинка: {squeeze(s.name)}]")

    for n, slide in enumerate(deck.slides, 1):
        title = slide.shapes.title
        name = squeeze(title.text) if title is not None and title.has_text_frame else ""
        hidden = " (скрытый)" if slide._element.get("show") == "0" else ""
        out.add(f"## Слайд {n}{hidden}" + (f": {name}" if name else ""))
        for s in slide.shapes:
            shape(s, title)
        if slide.has_notes_slide and (frame := slide.notes_slide.notes_text_frame) is not None:
            if notes := [t for p in frame.paragraphs if (t := squeeze(p.text))]:
                out.add("[Заметки докладчика]")
                for t in notes:
                    out.add(t)
        out.add()
    return out, "PowerPoint", len(deck.slides)


# ───────────────────────── pdf ─────────────────────────


def open_pdf(path):
    import pypdfium2 as pdfium

    try:
        return pdfium.PdfDocument(path)
    except pdfium.PdfiumError as e:
        if "password" in str(e).lower():
            raise Refused("PDF защищён паролем. Попроси пользователя снять защиту.") from e
        raise


def read_pdf(path):
    doc = open_pdf(path)
    out = Text()
    total = len(doc)
    for n in range(total):
        if out.full:
            break
        page = doc[n]
        words = page.get_textpage()
        # U+FFFE — перенос слова в конце строки: склеиваем
        text = words.get_text_bounded().replace("\ufffe\r\n", "").replace("\ufffe", "")
        lines = [t for x in text.splitlines() if (t := squeeze(x))]
        out.add(f"## Страница {n + 1} из {total}")
        drawn = any(True for _ in page.get_objects(max_depth=3)) if not lines else has_picture(page)
        scan = drawn and sum(map(len, lines)) < FEW_CHARS
        if not lines:
            lines = ["[на странице нет текста: вероятно, скан или рисунок]" if drawn else "[пустая страница]"]
        if scan and not out.full:
            out.scans[len(out.lines)] = n + 1
        for t in lines:
            out.add(t)
        out.add()
        words.close()
        page.close()
    return out, "PDF", total


def has_picture(page):
    import pypdfium2.raw as raw

    return any(True for _ in page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE], max_depth=3))


# ───────────────────────── картинки для модели ─────────────────────────


def shrink(width, height):
    """Во сколько раз уменьшить. Предел по площади: длинный снимок экрана остаётся читаемым."""
    return min(1, (MAX_PIXELS / (width * height)) ** 0.5, MAX_SIDE / max(width, height))


def encode(im, **extra):
    from PIL import Image

    k = shrink(*im.size)
    if k < 1:
        im = im.resize((max(1, int(im.width * k)), max(1, int(im.height * k))), Image.Resampling.LANCZOS)
    if im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info:
        rgba = im.convert("RGBA")
        im = Image.new("RGB", rgba.size, "white")  # прозрачный фон иначе станет чёрным
        im.paste(rgba, mask=rgba.getchannel("A"))
    buf = io.BytesIO()
    im.convert("RGB").save(buf, "JPEG", quality=88)
    return {"data": base64.b64encode(buf.getvalue()).decode(), "width": im.width, "height": im.height, **extra}


def picture(path):
    from PIL import Image, ImageOps, UnidentifiedImageError
    import pi_heif

    Image.MAX_IMAGE_PIXELS = None  # свой предел ниже, до распаковки
    pi_heif.register_heif_opener()
    try:
        im = Image.open(path)
    except UnidentifiedImageError as e:
        raise Refused("Файл повреждён: это не картинка.") from e
    with im:
        size = im.size
        if size[0] * size[1] > MAX_SOURCE_PIXELS:
            raise Refused(f"Картинка слишком большая: {size[0]}×{size[1]}, предел {MAX_SOURCE_PIXELS // 10**6} Мп.")
        frames = getattr(im, "n_frames", 1)
        im.draft("RGB", tuple(int(x * shrink(*size)) for x in size))  # большой JPEG сразу читается мельче
        im = ImageOps.exif_transpose(im)
        if (im.width > im.height) != (size[0] > size[1]):
            size = size[::-1]  # снимок был повёрнут меткой EXIF
        return [encode(im, source=list(size), frames=frames)]


def view(path, first, limit):
    """Страницы подряд с номера first — для просмотра готового документа."""
    if Path(path).suffix.lower() != ".pdf":
        return {"images": picture(path), "total": None}
    total = len(open_pdf(path))
    if first > total:
        raise Refused(f"В документе страниц: {total}, offset={first} за концом.")
    return {"images": pages(path, range(first, min(total, first + limit - 1) + 1)), "total": total}


def pages(path, numbers):
    doc = open_pdf(path)
    out = []
    for n in numbers:
        page = doc[n - 1]
        width, height = page.get_size()
        k = min((MAX_PIXELS / (width * height)) ** 0.5, MAX_SIDE / max(width, height))
        out.append(encode(page.render(scale=k).to_pil(), page=n))
        page.close()
    return out


# ───────────────────────── запуск ─────────────────────────

ZIPPED = {".docx": read_docx, ".docm": read_docx, ".xlsx": read_xlsx, ".xlsm": read_xlsx, ".pptx": read_pptx, ".pptm": read_pptx}


def check_zip(path):
    """Размеры — по каталогу архива, до распаковки: защита от zip-бомбы."""
    with open(path, "rb") as f:
        magic = f.read(8)
    if magic == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        raise Refused("Файл защищён паролем или сохранён в старом формате Office. Попроси пользователя снять защиту или пересохранить его.")
    try:
        with zipfile.ZipFile(path) as z:
            parts = z.infolist()
    except zipfile.BadZipFile as e:
        raise Refused("Файл повреждён: это не документ Office.") from e
    if len(parts) > MAX_PARTS or sum(p.file_size for p in parts) > MAX_UNPACKED:
        raise Refused(f"Документ слишком велик в распакованном виде (предел {MAX_UNPACKED // 2**20} МБ).")


def main(path, images=None):
    resource.setrlimit(resource.RLIMIT_CPU, (CPU_SECONDS, CPU_SECONDS))
    kind = Path(path).suffix.lower()
    if images is not None:
        return {"images": pages(path, [int(n) for n in images]) if kind == ".pdf" else picture(path)}
    if kind in ZIPPED:
        check_zip(path)
    elif kind != ".pdf":
        raise Refused(f"Формат {kind or 'без расширения'} не поддерживается.")
    out, name, count = ZIPPED.get(kind, read_pdf)(path)
    while out.lines and not out.lines[-1]:
        out.lines.pop()
    return {"text": "\n".join(out.lines), "kind": name, "count": count, "scans": sorted(out.scans.items())}


if __name__ == "__main__":
    try:
        if sys.argv[2:3] == ["--view"]:
            resource.setrlimit(resource.RLIMIT_CPU, (CPU_SECONDS, CPU_SECONDS))
            answer = view(sys.argv[1], int(sys.argv[3]), int(sys.argv[4]))
        else:
            flag = sys.argv[2:3] == ["--images"]
            answer = main(sys.argv[1], sys.argv[3:] if flag else None)
    except Refused as e:
        answer = {"error": str(e)}
    except ImportError:  # окружение старее скрипта
        answer = {"error": "Чтение документов устарело. Попроси пользователя выполнить в терминале: harness docs install"}
    except Exception as e:  # чужой файл может быть испорчен как угодно
        answer = {"error": f"Файл повреждён или не читается ({type(e).__name__}: {squeeze(e)[:200]})."}
    sys.stdout.buffer.write(json.dumps(answer, ensure_ascii=False).encode("utf-8", "replace") + b"\n")
