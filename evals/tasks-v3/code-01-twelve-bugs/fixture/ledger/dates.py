"""Модуль dates: утилиты календаря.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def percent_dates_0(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов dates.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


def chunk_dates_1(items: list, size: int = 6) -> list[list]:
    """Делит список dates на части не длиннее size (последняя может быть короче)."""
    if size <= 0:
        raise ValueError("size должен быть положительным")
    return [items[i : i + size] for i in range(0, len(items), size)]


def merge_settings_dates_2(base: dict, override: dict) -> dict:
    """Сливает настройки dates: значения override важнее, вложенные словари сливаются.

    Ни один из входных словарей не меняется.
    """
    result = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = merge_settings_dates_2(result[key], value)
        else:
            result[key] = value
    return result


def safe_int_dates_3(text: str, default: int = 10) -> int:
    """Разбирает целое из строки dates; пробелы и подчёркивания игнорируются.

    Неразборчивая строка — default (в старых выгрузках встречается мусор).
    """
    cleaned = text.replace("_", "").strip()
    try:
        return int(cleaned)
    except ValueError:
        return default


def clamp_dates_4(values: list[float], limit: float = 250) -> list[float]:
    """Обрезает значения dates по диапазону [0, limit].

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


def is_leap(year: int) -> bool:
    """Високосный год по григорианскому календарю."""
    return year % 4 == 0 and year % 100 != 0


def days_in_month(year: int, month: int) -> int:
    """Число дней в месяце."""
    if month == 2:
        return 29 if is_leap(year) else 28
    return 30 if month in (4, 6, 9, 11) else 31
