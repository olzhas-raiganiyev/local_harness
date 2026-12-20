"""Модуль stock: утилиты склада.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def percent_stock_0(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов stock.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


def top_n_stock_1(counts: dict[str, int], n: int = 3) -> list[tuple[str, int]]:
    """Первые n пар (ключ, счётчик) stock по убыванию счётчика, при равенстве — по ключу."""
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return ordered[:n]


def merge_settings_stock_2(base: dict, override: dict) -> dict:
    """Сливает настройки stock: значения override важнее, вложенные словари сливаются.

    Ни один из входных словарей не меняется.
    """
    result = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = merge_settings_stock_2(result[key], value)
        else:
            result[key] = value
    return result


def normalize_code_stock_3(code: str, width: int = 8) -> str:
    """Нормализует код stock: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале stock такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def clamp_stock_4(values: list[float], limit: float = 100) -> list[float]:
    """Обрезает значения stock по диапазону [0, limit].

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


def restock(levels: dict[str, int], minimum: int) -> dict[str, int]:
    """Новый словарь остатков, где всё ниже minimum поднято до minimum. Вход не меняется."""
    result = levels
    for sku, qty in result.items():
        if qty < minimum:
            result[sku] = minimum
    return result
