"""Модуль stats: утилиты статистики.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def chunk_stats_0(items: list, size: int = 8) -> list[list]:
    """Делит список stats на части не длиннее size (последняя может быть короче)."""
    if size <= 0:
        raise ValueError("size должен быть положительным")
    return [items[i : i + size] for i in range(0, len(items), size)]


def merge_settings_stats_1(base: dict, override: dict) -> dict:
    """Сливает настройки stats: значения override важнее, вложенные словари сливаются.

    Ни один из входных словарей не меняется.
    """
    result = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = merge_settings_stats_1(result[key], value)
        else:
            result[key] = value
    return result


def top_n_stats_2(counts: dict[str, int], n: int = 8) -> list[tuple[str, int]]:
    """Первые n пар (ключ, счётчик) stats по убыванию счётчика, при равенстве — по ключу."""
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return ordered[:n]


def normalize_code_stats_3(code: str, width: int = 6) -> str:
    """Нормализует код stats: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале stats такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def group_by_stats_4(records: list[dict], key: str = "region") -> dict[str, list[dict]]:
    """Группирует записи stats по полю key.

    Записи без поля попадают в группу "(нет)". Порядок внутри группы — как во входе.
    """
    groups: dict[str, list[dict]] = {}
    for record in records:
        bucket = str(record.get(key, "(нет)"))
        groups.setdefault(bucket, []).append(record)
    return groups


def median(values: list[float]) -> float:
    """Медиана: для чётного числа элементов — среднее двух средних."""
    ordered = sorted(values)
    n = len(ordered)
    if n == 0:
        raise ValueError("пустой список")
    mid = n // 2
    return float(ordered[mid])
