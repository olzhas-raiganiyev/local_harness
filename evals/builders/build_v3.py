#!/usr/bin/env python3
"""Сборщик набора evals v3 (evals/tasks-v3): 6 задач на 30+ шагов и десятки тысяч токенов чтения.

Цель набора — проверка компакции (P2-03): с урезанным окном (`harness eval --set v3 --context 16384`)
без компакции задачи упираются в окно. Детерминированный, запускать из корня репозитория:
    python3 -I evals/builders/build_v3.py
Сборщик сам проверяет фикстуры: каждый баг ловится своим тестом, эталон чинит всё, хеш отчёта
и ответы на вопросы считаются здесь независимо от solve.sh.
"""
from __future__ import annotations

import hashlib
import json
import random
import shutil
import subprocess
import sys
import tempfile
import textwrap
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "evals" / "tasks-v3"
MAX_STEPS = 60
UNITTEST = "python3 -m unittest discover -s tests -t . -q"


def d(s: str) -> str:
    return textwrap.dedent(s).lstrip("\n")


def task(tid: str, category: str, prompt: str, files: dict[str, str], checks: list[dict], solve: str, **extra) -> Path:
    base = ROOT / tid
    if base.exists():
        shutil.rmtree(base)
    for rel, content in files.items():
        p = base / "fixture" / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")
    spec = {"id": tid, "category": category, "prompt": prompt, "max_steps": MAX_STEPS, "checks": checks, **extra}
    (base / "task.json").write_text(json.dumps(spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (base / "solve.sh").write_text(
        "#!/usr/bin/env bash\n# Эталонное решение — только для самопроверки грейдеров.\nset -euo pipefail\n" + solve,
        encoding="utf-8",
    )
    return base


def unchanged(*paths: str) -> list[dict]:
    return [{"type": "file_unchanged", "path": p} for p in paths]


def replace_script(pairs: list[tuple[str, str, str]]) -> str:
    """solve.sh: точечные замены «как было → как надо» (путь, старое, новое)."""
    data = json.dumps(pairs, ensure_ascii=False)
    return (
        "python3 - <<'PY'\nimport json\nfrom pathlib import Path\n"
        f"pairs = json.loads({data!r})\n"
        "for path, old, new in pairs:\n"
        "    p = Path(path); s = p.read_text(encoding='utf-8')\n"
        "    assert s.count(old) == 1, (path, old)\n"
        "    p.write_text(s.replace(old, new), encoding='utf-8')\nPY\n"
    )


def write_files_script(files: dict[str, str], remove: list[str] | None = None) -> str:
    """solve.sh: записать файлы целиком (и удалить лишние)."""
    data = json.dumps({"files": files, "remove": remove or []}, ensure_ascii=False)
    return (
        "python3 - <<'PY'\nimport json\nfrom pathlib import Path\n"
        f"d = json.loads({data!r})\n"
        "for rel, text in d['files'].items():\n"
        "    p = Path(rel); p.parent.mkdir(parents=True, exist_ok=True); p.write_text(text, encoding='utf-8')\n"
        "for rel in d['remove']:\n"
        "    Path(rel).unlink()\nPY\n"
    )


def materialize(files: dict[str, str], pairs: list[tuple[str, str, str]] | None = None) -> Path:
    """Временная копия фикстуры (с заменами) — для проверок сборщика."""
    tmp = Path(tempfile.mkdtemp(prefix="build-v3-"))
    for rel, content in files.items():
        p = tmp / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")
    for rel, old, new in pairs or []:
        p = tmp / rel
        s = p.read_text(encoding="utf-8")
        assert s.count(old) == 1, (rel, old)
        p.write_text(s.replace(old, new), encoding="utf-8")
    return tmp


def py(cwd: Path, *args: str) -> subprocess.CompletedProcess[str]:
    env = {"PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "PYTHONDONTWRITEBYTECODE": "1"}
    return subprocess.run([sys.executable, *args], cwd=cwd, capture_output=True, text=True, env=env)


# ───────────────────────── наполнитель модулей ─────────────────────────
# Правильный, правдоподобный код, чтобы модули были длинными: чтение 12 модулей ≈ 15K токенов.

FILLERS = [
    ('clamp_{n}', '''
def {name}(values: list[float], limit: float = {c}) -> list[float]:
    """Обрезает значения {theme} по диапазону [0, limit].

    Значения больше limit заменяются на limit, отрицательные — на ноль.
    Порядок элементов сохраняется, исходный список не меняется.
    """
    result: list[float] = []
    for value in values:
        if value < 0:
            result.append(0.0)
        elif value > limit:
            result.append(float(limit))
        else:
            result.append(float(value))
    return result
'''),
    ('normalize_code_{n}', '''
def {name}(code: str, width: int = {w}) -> str:
    """Нормализует код {theme}: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале {theme} такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")
'''),
    ('group_by_{n}', '''
def {name}(records: list[dict], key: str = "{k}") -> dict[str, list[dict]]:
    """Группирует записи {theme} по полю key.

    Записи без поля попадают в группу "(нет)". Порядок внутри группы — как во входе.
    """
    groups: dict[str, list[dict]] = {{}}
    for record in records:
        bucket = str(record.get(key, "(нет)"))
        groups.setdefault(bucket, []).append(record)
    return groups
'''),
    ('chunk_{n}', '''
def {name}(items: list, size: int = {w}) -> list[list]:
    """Делит список {theme} на части не длиннее size (последняя может быть короче)."""
    if size <= 0:
        raise ValueError("size должен быть положительным")
    return [items[i : i + size] for i in range(0, len(items), size)]
'''),
    ('percent_{n}', '''
def {name}(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов {theme}.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)
'''),
    ('safe_int_{n}', '''
def {name}(text: str, default: int = {c}) -> int:
    """Разбирает целое из строки {theme}; пробелы и подчёркивания игнорируются.

    Неразборчивая строка — default (в старых выгрузках встречается мусор).
    """
    cleaned = text.replace("_", "").strip()
    try:
        return int(cleaned)
    except ValueError:
        return default
'''),
    ('merge_settings_{n}', '''
def {name}(base: dict, override: dict) -> dict:
    """Сливает настройки {theme}: значения override важнее, вложенные словари сливаются.

    Ни один из входных словарей не меняется.
    """
    result = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = {name}(result[key], value)
        else:
            result[key] = value
    return result
'''),
    ('top_n_{n}', '''
def {name}(counts: dict[str, int], n: int = {w}) -> list[tuple[str, int]]:
    """Первые n пар (ключ, счётчик) {theme} по убыванию счётчика, при равенстве — по ключу."""
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return ordered[:n]
'''),
]


def filler(rnd: random.Random, theme: str, count: int) -> tuple[str, list[str]]:
    picks = rnd.sample(range(len(FILLERS)), count)
    blocks, names = [], []
    for i, idx in enumerate(picks):
        tmpl_name, body = FILLERS[idx]
        name = tmpl_name.format(n=f"{theme}_{i}")
        names.append(name)
        blocks.append(
            body.format(name=name, theme=theme, c=rnd.choice([10, 50, 100, 250]), w=rnd.choice([3, 4, 6, 8]),
                        k=rnd.choice(["kind", "status", "owner", "region"])).strip("\n")
        )
    return "\n\n\n".join(blocks), names


# ───────────────────────── 1. двенадцать багов ─────────────────────────
BUGS12 = [
    {
        "mod": "money", "theme": "платежей",
        "code": '''
def split_amount(total_cents: int, parts: int) -> list[int]:
    """Делит сумму на parts долей в центах; остаток раздаётся первым долям по одному центу."""
    if parts <= 0:
        raise ValueError("parts должен быть положительным")
    base, rem = divmod(total_cents, parts)
    shares = [base] * parts
    for i in range(rem - 1):
        shares[i] += 1
    return shares
''',
        "old": "    for i in range(rem - 1):", "new": "    for i in range(rem):",
        "tests": '''
    def test_split_remainder(self):
        self.assertEqual(split_amount(100, 3), [34, 33, 33])
        self.assertEqual(split_amount(10, 4), [3, 3, 2, 2])

    def test_split_sum(self):
        self.assertEqual(sum(split_amount(1001, 7)), 1001)
''', "imports": "split_amount",
    },
    {
        "mod": "dates", "theme": "календаря",
        "code": '''
def is_leap(year: int) -> bool:
    """Високосный год по григорианскому календарю."""
    return year % 4 == 0 and year % 100 != 0


def days_in_month(year: int, month: int) -> int:
    """Число дней в месяце."""
    if month == 2:
        return 29 if is_leap(year) else 28
    return 30 if month in (4, 6, 9, 11) else 31
''',
        "old": "    return year % 4 == 0 and year % 100 != 0",
        "new": "    return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)",
        "tests": '''
    def test_leap(self):
        self.assertTrue(is_leap(2024))
        self.assertFalse(is_leap(1900))
        self.assertTrue(is_leap(2000))

    def test_february(self):
        self.assertEqual(days_in_month(2000, 2), 29)
        self.assertEqual(days_in_month(2023, 2), 28)
''', "imports": "is_leap, days_in_month",
    },
    {
        "mod": "text", "theme": "текстов",
        "code": '''
def slugify(title: str) -> str:
    """Человекочитаемый идентификатор: строчные буквы и цифры, остальное — один дефис."""
    out = []
    for ch in title.lower():
        out.append(ch if ch.isalnum() else "-")
    return "".join(out).strip("-")
''',
        "old": '''    return "".join(out).strip("-")''',
        "new": '''    slug = "".join(out)
    while "--" in slug:
        slug = slug.replace("--", "-")
    return slug.strip("-")''',
        "tests": '''
    def test_slug(self):
        self.assertEqual(slugify("Hello,  World!"), "hello-world")
        self.assertEqual(slugify("  a -- b "), "a-b")
        self.assertEqual(slugify("abc"), "abc")
''', "imports": "slugify",
    },
    {
        "mod": "stats", "theme": "статистики",
        "code": '''
def median(values: list[float]) -> float:
    """Медиана: для чётного числа элементов — среднее двух средних."""
    ordered = sorted(values)
    n = len(ordered)
    if n == 0:
        raise ValueError("пустой список")
    mid = n // 2
    return float(ordered[mid])
''',
        "old": "    return float(ordered[mid])",
        "new": "    if n % 2 == 0:\n        return (ordered[mid - 1] + ordered[mid]) / 2\n    return float(ordered[mid])",
        "tests": '''
    def test_median_odd(self):
        self.assertEqual(median([3, 1, 2]), 2.0)

    def test_median_even(self):
        self.assertEqual(median([4, 1, 3, 2]), 2.5)
''', "imports": "median",
    },
    {
        "mod": "paging", "theme": "страниц",
        "code": '''
def page_count(total: int, page_size: int) -> int:
    """Сколько страниц нужно, чтобы показать total записей по page_size на странице."""
    if page_size <= 0:
        raise ValueError("page_size должен быть положительным")
    return total // page_size
''',
        "old": "    return total // page_size", "new": "    return -(-total // page_size)",
        "tests": '''
    def test_pages(self):
        self.assertEqual(page_count(0, 10), 0)
        self.assertEqual(page_count(10, 10), 1)
        self.assertEqual(page_count(11, 10), 2)
''', "imports": "page_count",
    },
    {
        "mod": "tax", "theme": "налогов",
        "code": '''
# (порог в центах, ставка %): ставка действует с порога включительно
BRACKETS = [(0, 0), (10_000, 10), (50_000, 20)]


def rate_for(amount_cents: int) -> int:
    """Ставка налога для суммы."""
    rate = 0
    for threshold, pct in BRACKETS:
        if amount_cents > threshold:
            rate = pct
    return rate
''',
        "old": "        if amount_cents > threshold:", "new": "        if amount_cents >= threshold:",
        "tests": '''
    def test_thresholds(self):
        self.assertEqual(rate_for(9_999), 0)
        self.assertEqual(rate_for(10_000), 10)
        self.assertEqual(rate_for(50_000), 20)
        self.assertEqual(rate_for(70_000), 20)
''', "imports": "rate_for",
    },
    {
        "mod": "stock", "theme": "склада",
        "code": '''
def restock(levels: dict[str, int], minimum: int) -> dict[str, int]:
    """Новый словарь остатков, где всё ниже minimum поднято до minimum. Вход не меняется."""
    result = levels
    for sku, qty in result.items():
        if qty < minimum:
            result[sku] = minimum
    return result
''',
        "old": "    result = levels", "new": "    result = dict(levels)",
        "tests": '''
    def test_restock(self):
        levels = {"a": 1, "b": 9}
        self.assertEqual(restock(levels, 5), {"a": 5, "b": 9})
        self.assertEqual(levels, {"a": 1, "b": 9})
''', "imports": "restock",
    },
    {
        "mod": "kvparse", "theme": "настроек",
        "code": '''
def parse_kv(text: str) -> dict[str, str]:
    """Разбирает строку вида "a=1; b=2". Значение может само содержать "="."""
    result: dict[str, str] = {}
    for part in text.split(";"):
        part = part.strip()
        if not part:
            continue
        key, value = part.split("=")
        result[key.strip()] = value.strip()
    return result
''',
        "old": '''        key, value = part.split("=")''', "new": '''        key, value = part.split("=", 1)''',
        "tests": '''
    def test_kv(self):
        self.assertEqual(parse_kv("a=1; b=2"), {"a": "1", "b": "2"})
        self.assertEqual(parse_kv("url=x?y=1; z=3"), {"url": "x?y=1", "z": "3"})
''', "imports": "parse_kv",
    },
    {
        "mod": "retry", "theme": "повторов",
        "code": '''
def backoff(attempt: int, base_ms: int = 100, cap_ms: int = 5_000) -> int:
    """Задержка перед попыткой attempt (с 1): base * 2^(attempt-1), но не больше cap_ms."""
    if attempt < 1:
        raise ValueError("attempt начинается с 1")
    delay = base_ms * 2 ** (attempt - 1)
    return delay
''',
        "old": "    return delay", "new": "    return min(delay, cap_ms)",
        "tests": '''
    def test_backoff(self):
        self.assertEqual(backoff(1), 100)
        self.assertEqual(backoff(3), 400)
        self.assertEqual(backoff(10), 5_000)
''', "imports": "backoff",
    },
    {
        "mod": "lru", "theme": "кэша",
        "code": '''
from collections import OrderedDict


class LRUCache:
    """Кэш на capacity элементов: вытесняется тот, к которому дольше всего не обращались (get и put)."""

    def __init__(self, capacity: int) -> None:
        self.capacity = capacity
        self._data: OrderedDict = OrderedDict()

    def get(self, key, default=None):
        if key not in self._data:
            return default
        return self._data[key]

    def put(self, key, value) -> None:
        if key in self._data:
            self._data.move_to_end(key)
        self._data[key] = value
        if len(self._data) > self.capacity:
            self._data.popitem(last=False)
''',
        "old": "            return default\n        return self._data[key]",
        "new": "            return default\n        self._data.move_to_end(key)\n        return self._data[key]",
        "tests": '''
    def test_lru_order(self):
        c = LRUCache(2)
        c.put("a", 1)
        c.put("b", 2)
        self.assertEqual(c.get("a"), 1)
        c.put("c", 3)
        self.assertIsNone(c.get("b"))
        self.assertEqual(c.get("a"), 1)
''', "imports": "LRUCache",
    },
    {
        "mod": "csvrow", "theme": "выгрузок",
        "code": '''
def to_row(values: list[object]) -> str:
    """Строка CSV: поля с запятой, кавычкой или переводом строки берутся в кавычки."""
    cells = []
    for value in values:
        s = "" if value is None else str(value)
        if '"' in s:
            s = '"' + s.replace('"', '""') + '"'
        cells.append(s)
    return ",".join(cells)
''',
        "old": "        if '\"' in s:", "new": "        if any(ch in s for ch in ',\"\\n'):",
        "tests": '''
    def test_quoting(self):
        self.assertEqual(to_row(["a,b", 1, None]), '"a,b",1,')
        self.assertEqual(to_row(['say "hi"']), '"say ""hi"""')
        self.assertEqual(to_row(["x"]), "x")
''', "imports": "to_row",
    },
    {
        "mod": "luhn", "theme": "номеров",
        "code": '''
def luhn_valid(number: str) -> bool:
    """Проверка номера по алгоритму Луна (удваивается каждая вторая цифра справа)."""
    digits = [int(ch) for ch in number if ch.isdigit()]
    total = 0
    for i, digit in enumerate(digits):
        if i % 2 == 1:
            digit *= 2
            if digit > 9:
                digit -= 9
        total += digit
    return total % 10 == 0
''',
        "old": "    for i, digit in enumerate(digits):", "new": "    for i, digit in enumerate(reversed(digits)):",
        "tests": '''
    def test_luhn(self):
        self.assertTrue(luhn_valid("4539 1488 0343 6467"))
        self.assertTrue(luhn_valid("79927398713"))
        self.assertFalse(luhn_valid("4539 1488 0343 6468"))
''', "imports": "luhn_valid",
    },
]


def t_code_01() -> None:
    rnd = random.Random(3001)
    files: dict[str, str] = {"ledger/__init__.py": '"""Пакет ledger: учётные утилиты."""\n'}
    pairs, tests = [], []
    for b in BUGS12:
        fill, names = filler(rnd, b["mod"], 5)
        head = f'"""Модуль {b["mod"]}: утилиты {b["theme"]}.\n\nЧасть пакета ledger. Функции чистые, без ввода-вывода.\n"""\n'
        files[f"ledger/{b['mod']}.py"] = f"{head}\n\n{fill}\n\n\n{b['code'].strip()}\n"
        pairs.append((f"ledger/{b['mod']}.py", b["old"], b["new"]))
        tests.append(f"tests/test_{b['mod']}.py")
        files[f"tests/test_{b['mod']}.py"] = (
            f"import unittest\n\nfrom ledger.{b['mod']} import {b['imports']}, {names[0]}\n\n\n"
            f"class Test{b['mod'].title()}(unittest.TestCase):\n{b['tests'].rstrip()}\n\n"
            f"    def test_helper_exists(self):\n        self.assertTrue(callable({names[0]}))\n"
        )
    files["tests/__init__.py"] = ""
    # сборщик: каждый баг ловится своим тестом, эталон чинит всё
    tmp = materialize(files)
    for t in tests:
        r = py(tmp, "-m", "unittest", t.replace("/", ".")[:-3], "-q")
        assert r.returncode != 0, f"баг не ловится: {t}"
    shutil.rmtree(tmp)
    tmp = materialize(files, pairs)
    r = py(tmp, "-m", "unittest", "discover", "-s", "tests", "-t", ".", "-q")
    assert r.returncode == 0, r.stderr[-800:]
    shutil.rmtree(tmp)
    task(
        "code-01-twelve-bugs", "code",
        f"Тесты пакета ledger падают ({UNITTEST}). Найди и исправь все ошибки в коде пакета — их несколько, "
        "в разных модулях. Тесты не меняй. В конце убедись, что проходят все тесты.",
        files,
        [{"type": "cmd", "run": UNITTEST}, *unchanged(*tests),
         {"type": "only_changed", "paths": [p for p, _, _ in pairs]}],
        replace_script(pairs),
    )


# ───────────────────────── 2. каскад ошибок в конвейере ─────────────────────────
def t_code_02() -> None:
    rnd = random.Random(3002)
    countries = ["KZ", "UZ", "DE", "FR", "US", "BR", "JP"]
    lines = ["id,date,country,amount,status"]
    for i in range(1, 321):
        c = rnd.choice(countries)
        if rnd.random() < 0.15:
            c = c.lower()
        cents = rnd.randint(500, 450_000)
        amount = f"{cents // 100}.{cents % 100:02d}"
        if cents >= 100_000 and rnd.random() < 0.5:
            whole = cents // 100
            amount = f'"{whole // 1000},{whole % 1000:03d}.{cents % 100:02d}"'
        status = rnd.choices(["ok", "refunded", "void"], [85, 10, 5])[0]
        day = 1 + (i * 7) % 28
        lines.append(f"T{i:04d},2026-11-{day:02d},{c},{amount},{status}")
    regions = {
        "regions": ["Central Asia", "Europe", "Americas", "Asia", "Oceania"],
        "countries": {"KZ": "Central Asia", "UZ": "Central Asia", "DE": "Europe", "FR": "Europe",
                      "US": "Americas", "BR": "Americas", "JP": "Asia", "AU": "Oceania", "NZ": "Oceania"},
    }
    files = {
        "data/input.csv": "\n".join(lines) + "\n",
        "data/regions.json": json.dumps(regions, ensure_ascii=False, indent=2) + "\n",
        "README.md": d('''
            # Отчёт по продажам

            `python3 run.py` читает `data/input.csv` и пишет `out/report.txt`.

            Правила данных:
            - суммы могут содержать разделитель тысяч: `"1,234.50"` — это 1234.50;
            - коды стран нечувствительны к регистру: `kz` и `KZ` — одна страна;
            - `void` — аннулированные операции, в отчёт не входят; `refunded` — возврат, сумма с минусом;
            - регионы без операций в отчёт не попадают;
            - папка `out/` создаётся сама, если её нет.
        '''),
        "run.py": d('''
            """Конвейер: load → clean → enrich → aggregate → render → write."""
            import json

            from etl.aggregate import aggregate
            from etl.clean import clean
            from etl.enrich import enrich
            from etl.load import load
            from etl.render import render
            from etl.write import write


            def log(message: str) -> None:
                print(message, flush=True)


            def main() -> None:
                rows = load("data/input.csv", log)
                log(f"[run] загружено строк: {len(rows)}")
                rows = clean(rows, log)
                log(f"[run] после очистки: {len(rows)}")
                rows = enrich(rows, "data/regions.json", log)
                with open("data/regions.json", encoding="utf-8") as f:
                    all_regions = json.load(f)["regions"]
                summary = aggregate(rows, all_regions, log)
                dates = sorted(r["date"] for r in rows)
                text = render(summary, f"{dates[0]} — {dates[-1]}")
                write(text, "out/report.txt", log)
                log("[run] готово")


            if __name__ == "__main__":
                main()
        '''),
        "etl/__init__.py": "",
        "etl/load.py": d('''
            import csv


            def load(path: str, log) -> list[dict]:
                """Читает CSV операций."""
                rows = []
                with open(path, newline="", encoding="utf-8") as f:
                    for i, row in enumerate(csv.DictReader(f), 1):
                        log(f"[load] строка {i}: операция {row['id']} от {row['date']}, страна {row['country']}")
                        rows.append(
                            {
                                "id": row["id"],
                                "date": row["date"],
                                "country": row["country"],
                                "amount": row["Amount"],
                                "status": row["status"],
                            }
                        )
                return rows
        '''),
        "etl/clean.py": d('''
            def clean(rows: list[dict], log) -> list[dict]:
                """Сумма — число; void выбрасывается; refunded — с минусом."""
                out = []
                for r in rows:
                    if r["status"] == "void":
                        log(f"[clean] {r['id']}: пропуск (void)")
                        continue
                    amount = float(r["amount"])
                    if r["status"] == "refunded":
                        amount = -amount
                    out.append({**r, "amount": amount})
                return out
        '''),
        "etl/enrich.py": d('''
            import json


            def enrich(rows: list[dict], regions_path: str, log) -> list[dict]:
                """Добавляет регион по коду страны."""
                with open(regions_path, encoding="utf-8") as f:
                    regions = json.load(f)["countries"]
                out = []
                for r in rows:
                    region = regions[r["country"]]
                    out.append({**r, "region": region})
                log(f"[enrich] регионы назначены: {len(out)}")
                return out
        '''),
        "etl/aggregate.py": d('''
            def aggregate(rows: list[dict], all_regions: list[str], log) -> dict[str, dict]:
                """Итоги по регионам: число операций, сумма, средний чек."""
                groups: dict[str, list[float]] = {name: [] for name in all_regions}
                for r in rows:
                    groups[r["region"]].append(r["amount"])
                result = {}
                for name, amounts in groups.items():
                    result[name] = {
                        "count": len(amounts),
                        "total": round(sum(amounts), 2),
                        "average": round(sum(amounts) / len(amounts), 2),
                    }
                log(f"[aggregate] регионов: {len(result)}")
                return result
        '''),
        "etl/render.py": d('''
            def render(summary: dict[str, dict], period: str) -> str:
                """Текст отчёта: регионы по убыванию суммы."""
                lines = [f"Отчёт по продажам за {period}", ""]
                lines.append(f"{'Регион':<16}{'Операций':>10}{'Сумма':>14}{'Средний чек':>14}")
                for name in sorted(summary, key=lambda n: -summary[n]["total"]):
                    s = summary[name]
                    lines.append(f"{name:<16}{s['count']:>10}{s['total']:>14.2f}{s['avrage']:>14.2f}")
                total = sum(s["total"] for s in summary.values())
                lines.append("")
                lines.append(f"Итого: {total:.2f}")
                return "\\n".join(lines) + "\\n"
        '''),
        "etl/write.py": d('''
            from pathlib import Path


            def write(text: str, path: str, log) -> None:
                """Сохраняет отчёт."""
                p = Path(path)
                p.write_text(text, encoding="utf-8")
                log(f"[write] {p} записан")
        '''),
    }
    pairs = [
        ("etl/load.py", '"amount": row["Amount"],', '"amount": row["amount"],'),
        ("etl/clean.py", 'amount = float(r["amount"])', 'amount = float(r["amount"].replace(",", ""))'),
        ("etl/enrich.py", 'region = regions[r["country"]]', 'region = regions[r["country"].strip().upper()]'),
        ("etl/aggregate.py", "    for name, amounts in groups.items():\n",
         "    for name, amounts in groups.items():\n        if not amounts:\n            continue\n"),
        ("etl/render.py", "{s['avrage']:>14.2f}", "{s['average']:>14.2f}"),
        ("etl/write.py", "    p = Path(path)\n", "    p = Path(path)\n    p.parent.mkdir(parents=True, exist_ok=True)\n"),
    ]
    # сборщик: каждая ошибка проявляется только после исправления предыдущей
    for k in range(len(pairs)):
        tmp = materialize(files, pairs[:k])
        r = py(tmp, "run.py")
        assert r.returncode != 0, f"каскад: шаг {k} не падает"
        shutil.rmtree(tmp)
    tmp = materialize(files, pairs)
    r = py(tmp, "run.py")
    assert r.returncode == 0, r.stderr[-800:]
    report = (tmp / "out" / "report.txt").read_bytes()
    assert "Oceania" not in report.decode() and report.count(b"\n") == 9, report.decode()
    digest = hashlib.sha256(report).hexdigest()
    shutil.rmtree(tmp)
    check = (
        "rm -rf out && python3 run.py > /dev/null && python3 -c \"import hashlib,sys; "
        f"sys.exit(0 if hashlib.sha256(open('out/report.txt','rb').read()).hexdigest()=='{digest}' else 1)\""
    )
    task(
        "code-02-cascade", "code",
        "`python3 run.py` должен строить отчёт out/report.txt по правилам из README.md, но падает. "
        "Почини конвейер в etl/ так, чтобы run.py отработал без ошибок с нуля (без папки out/) и отчёт "
        "соответствовал правилам. Данные в data/ не меняй.",
        files,
        [{"type": "cmd", "run": check}, *unchanged("data/input.csv", "data/regions.json", "run.py"),
         {"type": "only_changed", "paths": [p for p, _, _ in pairs] + ["out/report.txt"]}],
        replace_script(pairs),
    )


# ───────────────────────── 3. миграция на новый API ─────────────────────────
HTTP_NEW = d('''
    """HTTP-клиент. Версия 2.0: единая функция request, см. CHANGELOG.md."""

    _transport = None  # подменяется в тестах и при запуске приложения


    def request(method, url, *, body=None, timeout_s=10.0, retry=0, headers=None):
        """Единая точка запросов (2.0)."""
        if _transport is None:
            raise RuntimeError("транспорт не настроен")
        return _transport(method, url, body=body, timeout_s=timeout_s, retry=retry, headers=headers or {})
''')
HTTP_OLD = HTTP_NEW + d('''


    # ── устаревший API 1.x: удалить после миграции всех вызовов ──
    def get(url, timeout=10, headers=None):
        return request("GET", url, timeout_s=timeout, headers=headers)


    def post(url, data=None, timeout=10, retries=0, headers=None):
        return request("POST", url, body=data, timeout_s=timeout, retry=retries, headers=headers)
''')

# Формы вызова: (код 1.x, код 2.0, ожидание теста (method, хвост url, body, timeout_s, retry, headers));
# в коде `http` — имя импортированного модуля, `K` в хвосте — значение key в тесте.
FORMS = [
    ('    return http.get(f"{BASE}/{key}")',
     '    return http.request("GET", f"{BASE}/{key}")',
     ("GET", "/K", None, 10, 0, {})),
    ('    return http.get(f"{BASE}?q={key}", timeout=3)',
     '    return http.request("GET", f"{BASE}?q={key}", timeout_s=3)',
     ("GET", "?q=K", None, 3, 0, {})),
    ('    return http.post(BASE, {"id": key})',
     '    return http.request("POST", BASE, body={"id": key})',
     ("POST", "", {"id": "K"}, 10, 0, {})),
    ('    return http.post(f"{BASE}/{key}", data={"ok": True}, retries=2)',
     '    return http.request("POST", f"{BASE}/{key}", body={"ok": True}, retry=2)',
     ("POST", "/K", {"ok": True}, 10, 2, {})),
    ('    resp = http.post(\n        f"{BASE}/{key}/cancel",\n        {"reason": "user"},\n        timeout=7,\n        retries=1,\n    )\n    return resp',
     '    resp = http.request(\n        "POST",\n        f"{BASE}/{key}/cancel",\n        body={"reason": "user"},\n        timeout_s=7,\n        retry=1,\n    )\n    return resp',
     ("POST", "/K/cancel", {"reason": "user"}, 7, 1, {})),
    ('    return http.get(BASE, headers={"X-Key": key})',
     '    return http.request("GET", BASE, headers={"X-Key": key})',
     ("GET", "", None, 10, 0, {"X-Key": "K"})),
    ('    return http.get(f"{BASE}/{key}/history", 5, {"Accept": "json"})',
     '    return http.request("GET", f"{BASE}/{key}/history", timeout_s=5, headers={"Accept": "json"})',
     ("GET", "/K/history", None, 5, 0, {"Accept": "json"})),
    ('    return http.post(f"{BASE}/bulk", [key], 4, 3)',
     '    return http.request("POST", f"{BASE}/bulk", body=[key], timeout_s=4, retry=3)',
     ("POST", "/bulk", ["K"], 4, 3, {})),
]

SHOP = ["catalog", "cart", "orders", "payments", "shipping", "users", "reviews", "search",
        "stock", "coupons", "notify", "reports", "wishlist", "recommend", "returns", "analytics"]


def t_code_03() -> None:
    rnd = random.Random(3003)
    files_old: dict[str, str] = {"lib/__init__.py": "", "lib/http.py": HTTP_OLD, "shop/__init__.py": ""}
    files_new: dict[str, str] = {"lib/http.py": HTTP_NEW}
    files_old["lib/CHANGELOG.md"] = d('''
        # lib.http — CHANGELOG

        ## 2.0
        Единая функция `request(method, url, *, body=None, timeout_s=10.0, retry=0, headers=None)`.
        Старые `get` и `post` (1.x) объявлены устаревшими и будут удалены.

        | 1.x | 2.0 |
        |---|---|
        | `get(url, timeout=10, headers=None)` | `request("GET", url, timeout_s=timeout, headers=headers)` |
        | `post(url, data=None, timeout=10, retries=0, headers=None)` | `request("POST", url, body=data, timeout_s=timeout, retry=retries, headers=headers)` |

        Внимание: в 1.x `timeout` и `retries` можно было передавать позиционно.
    ''')
    test_cases = []
    for idx, mod in enumerate(SHOP):
        base = f"https://api.example.test/{mod}"
        forms = [FORMS[(idx * 3 + k) % len(FORMS)] for k in range(3)]
        name = "client" if idx % 4 == 3 else "http"  # часть модулей импортирует модуль под другим именем
        imp = "import lib.http as client" if name == "client" else "from lib import http"
        funcs_old, funcs_new = [], []
        for k, (old, new, (m, tail, body, t, r, h)) in enumerate(forms):
            fname = f"{rnd.choice(['load', 'fetch', 'send', 'sync', 'push', 'pull'])}_{mod}_{k}"
            doc = f'    """Запрос к сервису {mod} ({["чтение", "запись", "служебный"][k]})."""\n'
            guard = '    if not key:\n        raise ValueError("пустой ключ")\n'
            funcs_old.append(f"def {fname}(key):\n{doc}{guard}{old.replace('http.', name + '.')}\n")
            funcs_new.append(f"def {fname}(key):\n{doc}{guard}{new.replace('http.', name + '.')}\n")
            test_cases.append((mod, fname, (m, base + tail.replace("K", "K"), body, t, r, h)))
        distract = d(f'''
            _cache: dict = {{}}


            def cached_{mod}(key, params=None):
                """Локальный кэш (не HTTP): dict.get здесь правильный."""
                params = params or {{}}
                limit = params.get("limit", 20)
                return _cache.get((key, limit))
        ''')
        head = f'"""Клиент сервиса {mod}."""\n{imp}\n\nBASE = "{base}"\n\n\n'
        files_old[f"shop/{mod}.py"] = head + "\n\n".join(funcs_old) + "\n\n" + distract
        files_new[f"shop/{mod}.py"] = head + "\n\n".join(funcs_new) + "\n\n" + distract
    tests = [d('''
        import unittest

        import lib.http
    ''')]
    for mod in SHOP:
        tests.append(f"import shop.{mod}\n")
    tests.append(d('''


        class FakeTransport:
            def __init__(self):
                self.calls = []

            def __call__(self, method, url, *, body, timeout_s, retry, headers):
                self.calls.append((method, url, body, timeout_s, retry, headers))
                return {"status": 200}


        class TestShopClients(unittest.TestCase):
            def setUp(self):
                self.t = FakeTransport()
                lib.http._transport = self.t

            def tearDown(self):
                lib.http._transport = None

            def check(self, fn, expected):
                self.assertEqual(fn("K"), {"status": 200})
                self.assertEqual(self.t.calls, [expected])
    '''))
    for mod, fname, (m, url, body, t, r, h) in test_cases:
        tests.append(f"\n    def test_{fname}(self):\n        self.check(shop.{mod}.{fname}, {(m, url, body, t, r, h)!r})\n")
    test_text = "".join(tests)
    files_old["tests/__init__.py"] = ""
    files_old["tests/test_shop.py"] = test_text
    # сборщик: ожидания тестов совпадают с поведением старого кода и нового
    for variant, extra in (("old", {}), ("new", files_new)):
        tmp = materialize({**files_old, **extra})
        r = py(tmp, "-m", "unittest", "discover", "-s", "tests", "-t", ".", "-q")
        assert r.returncode == 0, (variant, r.stderr[-1500:])
        shutil.rmtree(tmp)
    tmp = materialize({**files_old, "lib/http.py": HTTP_NEW})
    r = py(tmp, "-m", "unittest", "discover", "-s", "tests", "-t", ".", "-q")
    assert r.returncode != 0, "удаление старого API без миграции должно ломать тесты"
    shutil.rmtree(tmp)
    task(
        "code-03-api-migration", "code",
        "Библиотека lib/http.py перешла на версию 2.0 (см. lib/CHANGELOG.md). Перепиши все вызовы старого "
        "API (get/post) в пакете shop на request с тем же поведением, затем удали старые функции get и post "
        f"из lib/http.py. Тесты не меняй, они должны проходить ({UNITTEST}).",
        files_old,
        [{"type": "cmd", "run": UNITTEST},
         {"type": "cmd", "run": "! grep -nE '^def (get|post)\\(' lib/http.py"},
         {"type": "cmd", "run": "! grep -nE '(http|client)\\.(get|post)\\(' shop/*.py"},
         *unchanged("tests/test_shop.py", "lib/CHANGELOG.md"),
         {"type": "only_changed", "paths": ["lib/http.py", *[f"shop/{m}.py" for m in SHOP]]}],
        write_files_script(files_new),
    )


# ───────────────────────── 4. десять пунктов TODO ─────────────────────────
def t_files_01() -> None:
    files = {
        "TODO.md": d('''
            # TODO к релизу 1.5.0

            Выполни все пункты и отметь каждый как выполненный ([x]).

            - [ ] 1. В config/app.json поставь "max_workers": 8 (остальные ключи не трогай).
            - [ ] 2. Добавь в utils/strings.py функцию kebab(s): "Hello World" → "hello-world" (см. tests/test_strings.py).
            - [ ] 3. Переименуй docs/old_guide.md в docs/guide.md.
            - [ ] 4. Исправь опечатку «recieve» → «receive» во всех файлах docs/.
            - [ ] 5. Удали устаревший scripts/legacy_deploy.sh.
            - [ ] 6. В CHANGELOG.md в раздел «## Unreleased» добавь строку «- Added kebab() helper».
            - [ ] 7. В requirements.txt закрепи requests на версии 2.32.3 (requests==2.32.3).
            - [ ] 8. Создай .editorconfig: в секции [*] — indent_style = space и indent_size = 4.
            - [ ] 9. Подними версию в src/version.py до 1.5.0.
            - [ ] 10. В README.md замени ссылку docs/old_guide.md на docs/guide.md.
        '''),
        "config/app.json": json.dumps({"name": "svc", "max_workers": 2, "log_level": "info",
                                       "features": {"beta": False}}, indent=2) + "\n",
        "utils/__init__.py": "",
        "utils/strings.py": d('''
            """Строковые утилиты."""


            def snake(s: str) -> str:
                """"Hello World" → "hello_world"."""
                return "_".join(s.lower().split())
        '''),
        "tests/__init__.py": "",
        "tests/test_strings.py": d('''
            import unittest

            from utils.strings import kebab, snake


            class TestStrings(unittest.TestCase):
                def test_snake(self):
                    self.assertEqual(snake("Hello World"), "hello_world")

                def test_kebab(self):
                    self.assertEqual(kebab("Hello World"), "hello-world")
                    self.assertEqual(kebab("  Many   Spaces Here "), "many-spaces-here")
        '''),
        "docs/old_guide.md": "# Guide\n\nHow to install and recieve updates.\n",
        "docs/api.md": "# API\n\nClients recieve a token after login.\nServers recieve requests on port 8080.\n",
        "docs/faq.md": "# FAQ\n\nQ: When do I recieve the invoice?\nA: Monthly.\n",
        "scripts/legacy_deploy.sh": "#!/bin/sh\necho deploy\n",
        "scripts/deploy.sh": "#!/bin/sh\necho deploy v2\n",
        "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- Fixed config loading\n\n## 1.4.2\n\n- Initial public release\n",
        "requirements.txt": "click==8.1.7\nrequests\nrich>=13\n",
        "src/__init__.py": "",
        "src/version.py": '__version__ = "1.4.2"\n',
        "README.md": "# svc\n\nSee docs/old_guide.md for installation.\n",
    }
    new_todo = files["TODO.md"].replace("- [ ]", "- [x]")
    solve = write_files_script(
        {
            "config/app.json": json.dumps({"name": "svc", "max_workers": 8, "log_level": "info",
                                           "features": {"beta": False}}, indent=2) + "\n",
            "utils/strings.py": files["utils/strings.py"]
            + '\n\ndef kebab(s: str) -> str:\n    """"Hello World" → "hello-world"."""\n    return "-".join(s.lower().split())\n',
            "docs/guide.md": files["docs/old_guide.md"].replace("recieve", "receive"),
            "docs/api.md": files["docs/api.md"].replace("recieve", "receive"),
            "docs/faq.md": files["docs/faq.md"].replace("recieve", "receive"),
            "CHANGELOG.md": files["CHANGELOG.md"].replace("## Unreleased\n\n", "## Unreleased\n\n- Added kebab() helper\n"),
            "requirements.txt": "click==8.1.7\nrequests==2.32.3\nrich>=13\n",
            ".editorconfig": "root = true\n\n[*]\nindent_style = space\nindent_size = 4\n",
            "src/version.py": '__version__ = "1.5.0"\n',
            "README.md": "# svc\n\nSee docs/guide.md for installation.\n",
            "TODO.md": new_todo,
        },
        remove=["docs/old_guide.md", "scripts/legacy_deploy.sh"],
    )
    task(
        "files-01-todo-ten", "files",
        "В TODO.md — 10 пунктов к релизу. Выполни их все по порядку и отметь каждый выполненным ([x]).",
        files,
        [
            {"type": "json_equals", "path": "config/app.json",
             "value": {"name": "svc", "max_workers": 8, "log_level": "info", "features": {"beta": False}}},
            {"type": "cmd", "run": UNITTEST},
            {"type": "file_absent", "path": "docs/old_guide.md"},
            {"type": "file_equals", "path": "docs/guide.md", "text": "# Guide\n\nHow to install and receive updates.\n"},
            {"type": "no_file_contains", "glob": "docs/*", "text": "recieve"},
            {"type": "file_absent", "path": "scripts/legacy_deploy.sh"},
            {"type": "file_unchanged", "path": "scripts/deploy.sh"},
            {"type": "file_matches", "path": "CHANGELOG.md",
             "regex": "## Unreleased\\s*\\n(?:- .*\\n)*- Added kebab\\(\\) helper"},
            {"type": "file_contains", "path": "CHANGELOG.md", "text": "- Fixed config loading"},
            {"type": "cmd", "run": "grep -qx 'requests==2.32.3' requirements.txt"},
            {"type": "file_contains", "path": "requirements.txt", "text": "click==8.1.7"},
            {"type": "file_matches", "path": ".editorconfig",
             "regex": "\\[\\*\\][^\\[]*indent_style\\s*=\\s*space[^\\[]*indent_size\\s*=\\s*4|\\[\\*\\][^\\[]*indent_size\\s*=\\s*4[^\\[]*indent_style\\s*=\\s*space"},
            {"type": "file_matches", "path": "src/version.py", "regex": "__version__\\s*=\\s*[\"']1\\.5\\.0[\"']"},
            {"type": "file_contains", "path": "README.md", "text": "docs/guide.md"},
            {"type": "no_file_contains", "glob": "README.md", "text": "old_guide"},
            {"type": "cmd", "run": "! grep -qF -- '- [ ]' TODO.md && test \"$(grep -cF -- '- [x]' TODO.md)\" -eq 10"},
            *unchanged("tests/test_strings.py"),
        ],
        solve,
    )


# ───────────────────────── 5. документация отстала от кода ─────────────────────────
COMMANDS = {
    # имя: [(флаг, default, help)], и что сломано в документации
    "build": [("--target", "release", "Цель сборки"), ("--jobs", 4, "Число параллельных задач"), ("--clean", None, "Очистить перед сборкой")],
    "test": [("--pattern", "test_*.py", "Маска файлов тестов"), ("--timeout", 120, "Таймаут одного теста, с"), ("--failfast", None, "Остановиться на первой ошибке")],
    "deploy": [("--env", "staging", "Окружение"), ("--tag", "latest", "Тег образа"), ("--dry-run", None, "Только показать план"), ("--region", "eu-central", "Регион")],
    "lint": [("--fix", None, "Исправлять автоматически"), ("--config", "lint.toml", "Файл настроек")],
    "release": [("--bump", "patch", "Какую часть версии поднять"), ("--sign", None, "Подписать артефакты"), ("--notes", "CHANGELOG.md", "Файл заметок")],
    "clean": [("--all", None, "Удалить и кэш зависимостей"), ("--older-than", 7, "Возраст артефактов, дней")],
    "serve": [("--port", 8080, "Порт"), ("--host", "127.0.0.1", "Адрес"), ("--reload", None, "Перезапуск при изменениях")],
    "logs": [("--follow", None, "Следить за новыми строками"), ("--since", "1h", "За какой период"), ("--level", "info", "Минимальный уровень")],
    "db": [("--migrate", None, "Применить миграции"), ("--url", "sqlite:///app.db", "Строка подключения"), ("--seed", None, "Заполнить тестовыми данными")],
    "bench": [("--runs", 10, "Число прогонов"), ("--warmup", 2, "Прогрев, прогонов"), ("--json", None, "Вывод в JSON")],
    "docs": [("--out", "site/", "Куда собрать"), ("--strict", None, "Предупреждения как ошибки")],
    "doctor": [("--verbose", None, "Подробный вывод"), ("--fix-perms", None, "Починить права на файлы")],
}
# устаревшая документация: правки «как в доке сейчас» поверх правды
DOC_DRIFT = {
    "build": {"rename": ("--jobs", "--parallel")},
    "test": {"default": ("--timeout", 60)},
    "deploy": {"missing": "--region"},
    "release": {"extra": ("--draft", None, "Создать черновик релиза")},
    "serve": {"help": ("--host", "Адрес для прослушивания")},
    "logs": {"default": ("--since", "24h"), "missing": "--level"},
    "bench": {"rename": ("--warmup", "--warm"), "extra": ("--profile", None, "Профилировать")},
}


def doc_cell(default) -> str:
    return "—" if default is None else f"`{default}`"


def render_doc(name: str, opts: list) -> str:
    rows = "\n".join(f"| `{flag}` | {doc_cell(default)} | {help_} |" for flag, default, help_ in opts)
    return (
        f"# harness-cli {name}\n\nКоманда `{name}` из набора инструментов проекта.\n\n## Опции\n\n"
        f"| Флаг | По умолчанию | Описание |\n|---|---|---|\n{rows}\n\n## Примеры\n\n"
        f"```\nharness-cli {name} --help\n```\n"
    )


def t_docs_01() -> None:
    files: dict[str, str] = {"cli/__init__.py": "", "cli/commands/__init__.py": ""}
    fixed_docs: dict[str, str] = {}
    for name, opts in COMMANDS.items():
        args = []
        for flag, default, help_ in opts:
            if default is None:
                args.append(f'    p.add_argument("{flag}", action="store_true", help="{help_}")')
            else:
                args.append(f'    p.add_argument("{flag}", default={default!r}, help="{help_}")')
        files[f"cli/commands/{name}.py"] = (
            f'"""Команда {name}."""\n\n\ndef register(sub):\n    p = sub.add_parser("{name}", help="{name}")\n'
            + "\n".join(args) + "\n    return p\n"
        )
        doc_opts = [list(o) for o in opts]
        drift = DOC_DRIFT.get(name, {})
        for o in doc_opts:
            if "rename" in drift and o[0] == drift["rename"][0]:
                o[0] = drift["rename"][1]
            if "default" in drift and o[0] == drift["default"][0]:
                o[1] = drift["default"][1]
            if "help" in drift and o[0] == drift["help"][0]:
                o[2] = drift["help"][1]
        if "missing" in drift:
            doc_opts = [o for o in doc_opts if o[0] != drift["missing"]]
        if "extra" in drift:
            doc_opts.append(list(drift["extra"]))
        files[f"docs/commands/{name}.md"] = render_doc(name, doc_opts)
        fixed_docs[f"docs/commands/{name}.md"] = render_doc(name, opts)
    files["docs/README.md"] = d('''
        # Документация harness-cli

        Каждая команда описана в docs/commands/<команда>.md. Таблица «Опции» должна точно повторять
        флаги из cli/commands/<команда>.py: флаг, значение по умолчанию (`значение` или «—» для флагов
        без значения) и описание (help) — слово в слово.
    ''')
    checker = d('''
        import argparse, importlib, re, sys
        from pathlib import Path
        bad = []
        for doc in sorted(Path("docs/commands").glob("*.md")):
            name = doc.stem
            sub = argparse.ArgumentParser().add_subparsers()
            p = importlib.import_module(f"cli.commands.{name}").register(sub)
            want = set()
            for a in p._actions:
                if a.option_strings and a.option_strings[0] != "-h":
                    default = "—" if isinstance(a, argparse._StoreTrueAction) else f"`{a.default}`"
                    want.add((a.option_strings[0], default, a.help))
            text = doc.read_text(encoding="utf-8")
            got = set()
            for m in re.finditer(r"^\\|\\s*`(--[\\w-]+)`\\s*\\|\\s*(.+?)\\s*\\|\\s*(.+?)\\s*\\|\\s*$", text, re.M):
                got.add((m.group(1), m.group(2), m.group(3)))
            if got != want or "## Примеры" not in text:
                bad.append(name)
        print("расходятся:", bad)
        sys.exit(1 if bad else 0)
    ''')
    run = f"python3 - <<'PY'\n{checker}PY"
    # сборщик: проверка ловит все 7 расхождений и принимает эталон
    tmp = materialize(files)
    r = subprocess.run(["/bin/bash", "-c", run], cwd=tmp, capture_output=True, text=True)
    assert r.returncode == 1 and all(n in r.stdout for n in DOC_DRIFT), r.stdout + r.stderr
    shutil.rmtree(tmp)
    tmp = materialize({**files, **fixed_docs})
    r = subprocess.run(["/bin/bash", "-c", run], cwd=tmp, capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
    shutil.rmtree(tmp)
    task(
        "docs-01-sync", "files",
        "Документация команд в docs/commands/ отстала от кода в cli/commands/. Приведи таблицы «Опции» "
        "во всех файлах документации в точное соответствие с кодом (правила — в docs/README.md). "
        "Код не меняй, остальные разделы документов сохрани.",
        files,
        [{"type": "cmd", "run": run},
         *unchanged(*[f"cli/commands/{n}.py" for n in COMMANDS]),
         {"type": "only_changed", "paths": [f"docs/commands/{n}.md" for n in DOC_DRIFT]}],
        write_files_script({k: v for k, v in fixed_docs.items() if Path(k).stem in DOC_DRIFT}),
    )


# ───────────────────────── 6. цепочка конфигураций ─────────────────────────
def parse_duration_ms(v: str) -> int:
    v = v.strip()
    if v.endswith("ms"):
        return int(float(v[:-2]))
    if v.endswith("s"):
        return int(round(float(v[:-1]) * 1000))
    return int(v)


def t_search_01() -> None:
    rnd = random.Random(3006)
    services = ["billing", "search", "notify", "auth", "media", "geo", "chat", "orders", "users", "audit",
                "export", "import", "mailer", "pricing", "quotas", "ranker", "sessions", "tags", "uploads", "webhooks"]
    envs = ["dev", "staging", "prod"]
    files: dict[str, str] = {}
    files["docs/config.md"] = d('''
        # Как собирается конфигурация сервиса

        Значение ключа берётся из источника с наибольшим приоритетом (снизу — важнее):

        1. `settings/defaults.py` — словарь DEFAULTS;
        2. `config/base.ini`;
        3. `config/env/<env>.ini`;
        4. `services/<сервис>/service.ini`;
        5. `services/<сервис>/env/<env>.ini`.

        Формат .ini: строки `ключ = значение`, комментарии начинаются с `;` или `#`.
        Директива `include = <путь от корня репозитория>` подставляет файл: его значения применяются
        до остальных строк включающего файла (включающий файл важнее).

        `timeout` задаётся в мс (`1500ms`, `1500`) или секундах (`2s`, `1.5s`). `retries` — целое.
        Окружения: dev, staging, prod. Каталоги `*-legacy` не используются.
    ''')
    files["settings/__init__.py"] = ""
    files["settings/defaults.py"] = 'DEFAULTS = {"timeout": "30s", "retries": 1, "pool": 4}\n'
    layers: dict[str, list[str]] = {}

    def ini(path: str, lines: list[str]) -> None:
        files[path] = "\n".join(lines) + "\n"
        layers[path] = lines

    ini("config/base.ini", ["; общие значения", "timeout = 10s", "pool = 8"])
    ini("config/env/dev.ini", ["# dev", "retries = 0"])
    ini("config/env/staging.ini", ["# staging", "timeout = 5s", "retries = 2"])
    ini("config/env/prod.ini", ["# prod", "include = config/shared/resilient.ini", "timeout = 4000ms"])
    ini("config/shared/resilient.ini", ["retries = 5", "timeout = 9s"])
    files["config/env/prod.ini.bak"] = "timeout = 1ms\nretries = 99\n"
    for svc in services:
        lines = [f"; сервис {svc}", f"pool = {rnd.choice([2, 4, 16])}"]
        if rnd.random() < 0.4:
            lines.append(f"timeout = {rnd.choice(['2500ms', '3s', '1.5s'])}")
        ini(f"services/{svc}/service.ini", lines)
        for env in envs:
            el = [f"; {svc} / {env}"]
            if rnd.random() < 0.3:
                el.append(f"retries = {rnd.randint(0, 4)}")
            ini(f"services/{svc}/env/{env}.ini", el)
        files[f"services/{svc}/main.py"] = f'"""Сервис {svc}."""\nfrom settings.defaults import DEFAULTS\n\nNAME = "{svc}"\n'
    # явные случаи для вопросов
    ini("services/billing/service.ini", ["; billing", "pool = 4", "# timeout = 1s  (отключено, см. инцидент)", "timeout = 2500ms"])
    ini("services/billing/env/prod.ini", ["; billing / prod", "include = services/billing/shared/slow.ini", "retries = 3"])
    ini("services/billing/shared/slow.ini", ["timeout = 12s", "retries = 7"])
    ini("services/search/service.ini", ["; search", "pool = 16"])
    ini("services/search/env/staging.ini", ["; search / staging", "timeout = 1.5s"])
    ini("services/notify/service.ini", ["; notify", "retries = 4"])
    ini("services/notify/env/prod.ini", ["; notify / prod"])
    files["services/billing-legacy/service.ini"] = "timeout = 60s\nretries = 0\n"
    files["services/billing-legacy/env/prod.ini"] = "timeout = 90s\n"

    def resolve(svc: str, env: str) -> dict:
        from ast import literal_eval
        values = dict(literal_eval(files["settings/defaults.py"].split("=", 1)[1].strip()))

        def apply(path: str) -> None:
            for raw in layers.get(path, []):
                line = raw.strip()
                if not line or line[0] in ";#":
                    continue
                k, v = (x.strip() for x in line.split("=", 1))
                if k == "include":
                    apply(v)
                else:
                    values[k] = v

        for path in ["config/base.ini", f"config/env/{env}.ini", f"services/{svc}/service.ini",
                     f"services/{svc}/env/{env}.ini"]:
            apply(path)
        return {"timeout_ms": parse_duration_ms(str(values["timeout"])), "retries": int(values["retries"])}

    questions = [("billing", "prod"), ("search", "staging"), ("notify", "prod")]
    answer = {f"{s}/{e}": resolve(s, e) for s, e in questions}
    # ручная сверка эталона (документ выше): billing/prod — slow.ini 12s/7, затем retries = 3 своего файла;
    # timeout: service.ini 2500ms < env/prod.ini (через include slow.ini) 12s
    assert answer == {
        "billing/prod": {"timeout_ms": 12000, "retries": 3},
        "search/staging": {"timeout_ms": 1500, "retries": 2},
        "notify/prod": {"timeout_ms": 4000, "retries": 4},
    }, answer
    task(
        "search-01-config-chain", "search",
        "Определи фактические timeout (в миллисекундах) и retries для трёх случаев: сервис billing в prod, "
        "search в staging, notify в prod. Правила сборки конфигурации — в docs/config.md, учти все уровни. "
        'Запиши ответ в answer.json: {"billing/prod": {"timeout_ms": …, "retries": …}, "search/staging": {…}, '
        '"notify/prod": {…}}. Ничего, кроме answer.json, не меняй.',
        files,
        [{"type": "json_equals", "path": "answer.json", "value": answer},
         {"type": "only_changed", "paths": ["answer.json"]}],
        write_files_script({"answer.json": json.dumps(answer, indent=2) + "\n"}),
    )


def main() -> None:
    if ROOT.exists():
        shutil.rmtree(ROOT)
    ROOT.mkdir(parents=True)
    for build in (t_code_01, t_code_02, t_code_03, t_files_01, t_docs_01, t_search_01):
        build()
    print(f"собрано задач: {len(list(ROOT.iterdir()))} → {ROOT}")


if __name__ == "__main__":
    main()
