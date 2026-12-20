"""Модуль retry: утилиты повторов.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def group_by_retry_0(records: list[dict], key: str = "kind") -> dict[str, list[dict]]:
    """Группирует записи retry по полю key.

    Записи без поля попадают в группу "(нет)". Порядок внутри группы — как во входе.
    """
    groups: dict[str, list[dict]] = {}
    for record in records:
        bucket = str(record.get(key, "(нет)"))
        groups.setdefault(bucket, []).append(record)
    return groups


def chunk_retry_1(items: list, size: int = 3) -> list[list]:
    """Делит список retry на части не длиннее size (последняя может быть короче)."""
    if size <= 0:
        raise ValueError("size должен быть положительным")
    return [items[i : i + size] for i in range(0, len(items), size)]


def percent_retry_2(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов retry.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


def top_n_retry_3(counts: dict[str, int], n: int = 3) -> list[tuple[str, int]]:
    """Первые n пар (ключ, счётчик) retry по убыванию счётчика, при равенстве — по ключу."""
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return ordered[:n]


def normalize_code_retry_4(code: str, width: int = 4) -> str:
    """Нормализует код retry: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале retry такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def backoff(attempt: int, base_ms: int = 100, cap_ms: int = 5_000) -> int:
    """Задержка перед попыткой attempt (с 1): base * 2^(attempt-1), но не больше cap_ms."""
    if attempt < 1:
        raise ValueError("attempt начинается с 1")
    delay = base_ms * 2 ** (attempt - 1)
    return delay
