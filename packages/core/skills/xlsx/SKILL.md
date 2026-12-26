---
name: xlsx
description: Создать или исправить таблицу Excel (xlsx) — смета, отчёт, расчёт с формулами
---

## When to Use
Нужен новый файл .xlsx или правка существующего. Прочитать xlsx умеет сам read_file, навык для этого не нужен.

## Procedure
Команда `docpy` в bash — это Python с библиотекой openpyxl и нашим модулем docs_kit. Всё уже установлено, искать на диске не нужно: сразу запускай `docpy`. В обычном python3 модуля docs_kit нет.

**Новая книга.** Сохрани скрипт через write_file в `make_book.py`, выполни `docpy make_book.py`, потом удали скрипт.

```python
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill

wb = Workbook()
ws = wb.active
ws.title = "Данные"
ws.append(["Регион", "Сумма"])
ws.append(["Алматы", 210000])                  # числа — числами, даты — datetime.date
for c in ws[1]:
    c.font = Font(bold=True)
    c.fill = PatternFill("solid", fgColor="DDE7F3")
ws.freeze_panes = "A2"
ws.column_dimensions["A"].width = 20           # иначе длинный текст обрежется

out = wb.create_sheet("Итоги")
out["A1"], out["B1"] = "Регион", "Сумма"
out["A2"] = "Алматы"
out["B2"] = "=SUMIF(Данные!A:A,A2,Данные!B:B)"  # расчёт — формулой
out["B2"].number_format = "#,##0"
wb.save("new.xlsx")
```

**Правка.**
1. `cp estimate.xlsx "$TMPDIR/before.xlsx"` — копия для сверки.
2. Открой и измени только нужные ячейки:

```python
from openpyxl import load_workbook
from docs_kit import insert_row

wb = load_workbook("estimate.xlsx")            # без data_only: иначе формулы пропадут
ws = wb["Смета"]
ws["C2"] = 460
insert_row(ws, 6)                              # новая строка 6, формулы всей книги сдвинуты
ws["A6"], ws["B6"], ws["C6"] = "Монтаж", 2, 45000
ws["D6"] = "=B6*C6"
ws["D7"] = "=SUM(D2:D6)"                       # диапазон итога продли сам
wb.save("estimate.xlsx")
```

insert_row копирует оформление строки выше и пишет, какие диапазоны не включают новую строку, — исправь их.

## Pitfalls
- `ws.insert_rows` не сдвигает формулы, итоги станут неверными. Нужен insert_row из docs_kit.
- Имена функций в формулах английские, разделитель — запятая: `=SUM(A1:A5)`, `=IF(A1>0,1,0)`.
- Лист с пробелом в имени — в кавычках: `='Лист 1'!A1`.
- Файл .xlsm открывай с `keep_vba=True`.
- openpyxl может потерять диаграммы сложного вида, сводные таблицы и срезы. Если сверка пишет «ПОТЕРЯНО» — верни копию и скажи пользователю.

## Verification
1. Правка: `docpy -m docs_kit diff "$TMPDIR/before.xlsx" estimate.xlsx` — в списке только нужные изменения. «Значение не сохранено» у формул — нормально: Excel посчитает при открытии.
2. read_file готового файла: каждая формула ссылается на нужные ячейки, диапазон итога включает все строки.
3. Посчитай итог в docpy отдельно и сравни со смыслом задачи; ответь пользователю этим числом.
4. read_file с `"view": true` — ширина столбцов и форматы чисел. Без LibreOffice значения формул могут быть пустыми.
