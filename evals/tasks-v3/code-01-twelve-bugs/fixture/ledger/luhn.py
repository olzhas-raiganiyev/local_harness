"""Модуль luhn: утилиты номеров.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def normalize_code_luhn_0(code: str, width: int = 3) -> str:
    """Нормализует код luhn: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале luhn такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def percent_luhn_1(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов luhn.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


def chunk_luhn_2(items: list, size: int = 6) -> list[list]:
    """Делит список luhn на части не длиннее size (последняя может быть короче)."""
    if size <= 0:
        raise ValueError("size должен быть положительным")
    return [items[i : i + size] for i in range(0, len(items), size)]


def top_n_luhn_3(counts: dict[str, int], n: int = 3) -> list[tuple[str, int]]:
    """Первые n пар (ключ, счётчик) luhn по убыванию счётчика, при равенстве — по ключу."""
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return ordered[:n]


def safe_int_luhn_4(text: str, default: int = 50) -> int:
    """Разбирает целое из строки luhn; пробелы и подчёркивания игнорируются.

    Неразборчивая строка — default (в старых выгрузках встречается мусор).
    """
    cleaned = text.replace("_", "").strip()
    try:
        return int(cleaned)
    except ValueError:
        return default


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
