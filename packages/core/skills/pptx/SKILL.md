---
name: pptx
description: Создать или исправить презентацию PowerPoint (pptx) — слайды и заметки докладчика
---

## When to Use
Нужен новый файл .pptx или правка существующего. Прочитать pptx умеет сам read_file, навык для этого не нужен.

## Procedure
Команда `docpy` в bash — это Python с библиотекой python-pptx и нашим модулем docs_kit. Всё уже установлено, искать на диске не нужно: сразу запускай `docpy`. В обычном python3 модуля docs_kit нет.

**Новая презентация.** Сначала выпиши для каждого слайда заголовок, 2–6 коротких строк и заметки. Сохрани скрипт через write_file в `make_deck.py`, выполни `docpy make_deck.py`, потом удали скрипт.

```python
from docs_kit import new_presentation

deck = new_presentation()                      # 16:9
s = deck.slides.add_slide(deck.slide_layouts[0])   # титульный
s.shapes.title.text = "Тема выступления"
s.placeholders[1].text = "Кто и когда"

slides = [
    ("Проблема", ["18 % заказов опаздывают", "Потери — 31 млн в год"], "Подробности для докладчика."),
]
for title, lines, notes in slides:
    s = deck.slides.add_slide(deck.slide_layouts[1])   # заголовок и список
    s.shapes.title.text = title
    s.placeholders[1].text = "\n".join(lines)          # строка — отдельный пункт
    s.notes_slide.notes_text_frame.text = notes
deck.save("new.pptx")
```

Таблица и картинка — на макете 5 (только заголовок):

```python
from pptx.util import Inches
t = s.shapes.add_table(3, 2, Inches(1), Inches(2), Inches(11), Inches(2)).table
t.cell(0, 0).text = "Год"
s.shapes.add_picture("chart.png", Inches(1), Inches(2), height=Inches(4.5))
```

**Правка.**
1. `cp talk.pptx "$TMPDIR/before.pptx"` — копия для сверки.
2. Скрипт с заменами:

```python
from pptx import Presentation
from docs_kit import replace_text

deck = Presentation("talk.pptx")
print(replace_text(deck, "2025", "2026"))      # сколько мест заменено, оформление сохранено
deck.save("talk.pptx")
```

## Pitfalls
- Заголовок — только в `shapes.title`, а не в отдельной надписи.
- Больше 6 строк или длинные фразы не помещаются: подробности — в заметки.
- Незаполненное поле видно как «Click to add text»: заполни или удали — `ph._element.getparent().remove(ph._element)`.
- Макеты в чужой презентации свои: посмотри `[l.name for l in deck.slide_layouts]`.

## Verification
1. Правка: `docpy -m docs_kit diff "$TMPDIR/before.pptx" talk.pptx` — только нужные изменения, строк «ПОТЕРЯНО» нет.
2. read_file готового файла: число слайдов, заголовки, строки, заметки.
3. read_file с `"view": true` — текст не вылезает за край и не перекрывается.
