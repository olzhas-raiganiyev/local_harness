"""Модуль money: утилиты платежей.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def percent_money_0(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов money.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


def safe_int_money_1(text: str, default: int = 100) -> int:
    """Разбирает целое из строки money; пробелы и подчёркивания игнорируются.

    Неразборчивая строка — default (в старых выгрузках встречается мусор).
    """
    cleaned = text.replace("_", "").strip()
    try:
        return int(cleaned)
    except ValueError:
        return default


def chunk_money_2(items: list, size: int = 6) -> list[list]:
    """Делит список money на части не длиннее size (последняя может быть короче)."""
    if size <= 0:
        raise ValueError("size должен быть положительным")
    return [items[i : i + size] for i in range(0, len(items), size)]


def normalize_code_money_3(code: str, width: int = 3) -> str:
    """Нормализует код money: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале money такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def group_by_money_4(records: list[dict], key: str = "status") -> dict[str, list[dict]]:
    """Группирует записи money по полю key.

    Записи без поля попадают в группу "(нет)". Порядок внутри группы — как во входе.
    """
    groups: dict[str, list[dict]] = {}
    for record in records:
        bucket = str(record.get(key, "(нет)"))
        groups.setdefault(bucket, []).append(record)
    return groups


def split_amount(total_cents: int, parts: int) -> list[int]:
    """Делит сумму на parts долей в центах; остаток раздаётся первым долям по одному центу."""
    if parts <= 0:
        raise ValueError("parts должен быть положительным")
    base, rem = divmod(total_cents, parts)
    shares = [base] * parts
    for i in range(rem - 1):
        shares[i] += 1
    return shares
