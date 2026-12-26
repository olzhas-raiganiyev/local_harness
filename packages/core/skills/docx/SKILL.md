---
name: docx
description: Создать или исправить документ Word (docx) — письмо, резюме, отчёт, договор
---

## When to Use
Нужен новый файл .docx или правка существующего. Прочитать docx умеет сам read_file, навык для этого не нужен.

## Procedure
Команда `docpy` в bash — это Python с библиотекой python-docx и нашим модулем docs_kit. Всё уже установлено, искать на диске не нужно: сразу запускай `docpy`. В обычном python3 модуля docs_kit нет.

**Новый документ.** Сохрани скрипт через write_file в `make_doc.py`, выполни `docpy make_doc.py`, потом удали скрипт.

```python
from docx import Document
from docx.shared import Pt, Cm

doc = Document()
doc.styles["Normal"].font.name = "Arial"
doc.styles["Normal"].font.size = Pt(11)

doc.add_heading("Название", level=0)          # заголовок документа
doc.add_paragraph("Обычный абзац.")
doc.add_heading("Раздел", level=1)            # раздел — стилем, а не жирным текстом
doc.add_paragraph("Пункт списка", style="List Bullet")
p = doc.add_paragraph("Срок: ")
p.add_run("30 апреля").bold = True

rows = [("Товар", "Цена"), ("Стол", "68 000")]
t = doc.add_table(rows=0, cols=2, style="Table Grid")
for row in rows:
    for cell, text in zip(t.add_row().cells, row):
        cell.text = text
for cell in t.rows[0].cells:
    cell.paragraphs[0].runs[0].bold = True

doc.add_picture("logo.png", width=Cm(4))      # только если картинка есть
doc.save("new.docx")
```

**Правка.** Меняй только то, о чём просили.
1. `cp letter.docx "$TMPDIR/before.docx"` — копия для сверки.
2. Скрипт с заменами:

```python
from docx import Document
from docs_kit import replace_text

doc = Document("letter.docx")
print(replace_text(doc, "ТОО «Вектор»", "ТОО «Горизонт»"))   # сколько мест заменено
doc.save("letter.docx")
```

replace_text меняет текст в абзацах, таблицах, колонтитулах, сносках и надписях и сохраняет оформление. 0 — такого текста нет: прочитай файл и скопируй точно.

Новый абзац после найденного: `copy.deepcopy(p._p)`, вставка `p._p.addnext(новый)`, затем замена текста в нём.

## Pitfalls
- `p.text = "..."` стирает жирный шрифт, ссылки и картинки абзаца. Для правки — replace_text.
- Не пересобирай чужой документ с нуля: потеряются логотип, колонтитулы и стили.
- Не выдумывай данные, которых нет в исходных файлах.

## Verification
1. Правка: `docpy -m docs_kit diff "$TMPDIR/before.docx" letter.docx` — в списке только нужные изменения, строк «ПОТЕРЯНО» нет.
2. read_file готового файла: ничего не пропущено, разделы — заголовками.
3. read_file с `"view": true` — как выглядит страница: ничего не обрезано и не съехало.
