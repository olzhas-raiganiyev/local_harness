"""Модуль tax: утилиты налогов.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def top_n_tax_0(counts: dict[str, int], n: int = 3) -> list[tuple[str, int]]:
    """Первые n пар (ключ, счётчик) tax по убыванию счётчика, при равенстве — по ключу."""
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return ordered[:n]


def merge_settings_tax_1(base: dict, override: dict) -> dict:
    """Сливает настройки tax: значения override важнее, вложенные словари сливаются.

    Ни один из входных словарей не меняется.
    """
    result = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = merge_settings_tax_1(result[key], value)
        else:
            result[key] = value
    return result


def clamp_tax_2(values: list[float], limit: float = 50) -> list[float]:
    """Обрезает значения tax по диапазону [0, limit].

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


def normalize_code_tax_3(code: str, width: int = 4) -> str:
    """Нормализует код tax: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале tax такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def percent_tax_4(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов tax.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


# (порог в центах, ставка %): ставка действует с порога включительно
BRACKETS = [(0, 0), (10_000, 10), (50_000, 20)]


def rate_for(amount_cents: int) -> int:
    """Ставка налога для суммы."""
    rate = 0
    for threshold, pct in BRACKETS:
        if amount_cents > threshold:
            rate = pct
    return rate
