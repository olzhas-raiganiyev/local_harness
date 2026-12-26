---
name: pdf
description: Создать PDF, объединить, разделить или повернуть страницы PDF
---

## When to Use
Нужен новый файл .pdf или работа со страницами существующего. Прочитать PDF умеет сам read_file, навык для этого не нужен.

## Procedure
Команда `docpy` в bash — это Python с библиотеками reportlab, pypdfium2 и нашим модулем docs_kit. Всё уже установлено, искать на диске не нужно: сразу запускай `docpy`. В обычном python3 модуля docs_kit нет.

**Новый PDF.** Сохрани скрипт через write_file в `make_pdf.py`, выполни `docpy make_pdf.py`, потом удали скрипт.

```python
from docs_kit import pdf_font
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import cm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

font = pdf_font()                              # шрифт с кириллицей
text = ParagraphStyle("text", fontName=font, fontSize=11, leading=15, spaceAfter=6)
head = ParagraphStyle("head", parent=text, fontName=font + "-Bold", fontSize=16, leading=20, spaceBefore=10)

table = Table([[Paragraph(str(c), text) for c in row] for row in [["Товар", "Цена"], ["Стол", "68 000"]]])
table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.5, colors.grey), ("VALIGN", (0, 0), (-1, -1), "TOP")]))
story = [Paragraph("Заголовок", head), Paragraph("Абзац с <b>жирным</b>.", text), Spacer(1, 0.4 * cm), table]
doc = SimpleDocTemplate("new.pdf", pagesize=A4, title="Заголовок", leftMargin=2 * cm, rightMargin=2 * cm)
doc.build(story)
```

**Страницы готовых PDF** (номера — с 0):

```python
import pypdfium2 as pdfium

out = pdfium.PdfDocument.new()
for path, pages in [("a.pdf", None), ("b.pdf", [0, 2])]:   # None — все страницы
    out.import_pages(pdfium.PdfDocument(path), pages)
out[0].set_rotation(90)
out.save("result.pdf")
```

## Pitfalls
- Без pdf_font() вместо русских букв будут чёрные квадраты.
- В Paragraph символы `&` и `<` из данных экранируй: `xml.sax.saxutils.escape(s)`.
- Текст внутри готового PDF не правится. Если есть исходник Word — правь его; если нет — скажи пользователю.
- Исходный PDF не перезаписывай: сохраняй в новый файл, если не просили иначе.

## Verification
1. read_file готового файла: число страниц, текст читается.
2. read_file с `"view": true` — буквы на месте, таблица не вылезает за край.
