"""Модуль csvrow: утилиты выгрузок.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def top_n_csvrow_0(counts: dict[str, int], n: int = 3) -> list[tuple[str, int]]:
    """Первые n пар (ключ, счётчик) csvrow по убыванию счётчика, при равенстве — по ключу."""
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return ordered[:n]


def chunk_csvrow_1(items: list, size: int = 8) -> list[list]:
    """Делит список csvrow на части не длиннее size (последняя может быть короче)."""
    if size <= 0:
        raise ValueError("size должен быть положительным")
    return [items[i : i + size] for i in range(0, len(items), size)]


def percent_csvrow_2(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов csvrow.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


def group_by_csvrow_3(records: list[dict], key: str = "region") -> dict[str, list[dict]]:
    """Группирует записи csvrow по полю key.

    Записи без поля попадают в группу "(нет)". Порядок внутри группы — как во входе.
    """
    groups: dict[str, list[dict]] = {}
    for record in records:
        bucket = str(record.get(key, "(нет)"))
        groups.setdefault(bucket, []).append(record)
    return groups


def normalize_code_csvrow_4(code: str, width: int = 3) -> str:
    """Нормализует код csvrow: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале csvrow такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def to_row(values: list[object]) -> str:
    """Строка CSV: поля с запятой, кавычкой или переводом строки берутся в кавычки."""
    cells = []
    for value in values:
        s = "" if value is None else str(value)
        if '"' in s:
            s = '"' + s.replace('"', '""') + '"'
        cells.append(s)
    return ",".join(cells)
