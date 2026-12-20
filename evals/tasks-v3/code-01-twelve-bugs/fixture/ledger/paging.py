"""Модуль paging: утилиты страниц.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def safe_int_paging_0(text: str, default: int = 250) -> int:
    """Разбирает целое из строки paging; пробелы и подчёркивания игнорируются.

    Неразборчивая строка — default (в старых выгрузках встречается мусор).
    """
    cleaned = text.replace("_", "").strip()
    try:
        return int(cleaned)
    except ValueError:
        return default


def percent_paging_1(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов paging.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


def merge_settings_paging_2(base: dict, override: dict) -> dict:
    """Сливает настройки paging: значения override важнее, вложенные словари сливаются.

    Ни один из входных словарей не меняется.
    """
    result = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = merge_settings_paging_2(result[key], value)
        else:
            result[key] = value
    return result


def normalize_code_paging_3(code: str, width: int = 3) -> str:
    """Нормализует код paging: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале paging такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def chunk_paging_4(items: list, size: int = 6) -> list[list]:
    """Делит список paging на части не длиннее size (последняя может быть короче)."""
    if size <= 0:
        raise ValueError("size должен быть положительным")
    return [items[i : i + size] for i in range(0, len(items), size)]


def page_count(total: int, page_size: int) -> int:
    """Сколько страниц нужно, чтобы показать total записей по page_size на странице."""
    if page_size <= 0:
        raise ValueError("page_size должен быть положительным")
    return total // page_size
