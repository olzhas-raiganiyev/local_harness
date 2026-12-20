"""Модуль text: утилиты текстов.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def merge_settings_text_0(base: dict, override: dict) -> dict:
    """Сливает настройки text: значения override важнее, вложенные словари сливаются.

    Ни один из входных словарей не меняется.
    """
    result = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = merge_settings_text_0(result[key], value)
        else:
            result[key] = value
    return result


def top_n_text_1(counts: dict[str, int], n: int = 4) -> list[tuple[str, int]]:
    """Первые n пар (ключ, счётчик) text по убыванию счётчика, при равенстве — по ключу."""
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return ordered[:n]


def percent_text_2(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов text.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


def group_by_text_3(records: list[dict], key: str = "status") -> dict[str, list[dict]]:
    """Группирует записи text по полю key.

    Записи без поля попадают в группу "(нет)". Порядок внутри группы — как во входе.
    """
    groups: dict[str, list[dict]] = {}
    for record in records:
        bucket = str(record.get(key, "(нет)"))
        groups.setdefault(bucket, []).append(record)
    return groups


def normalize_code_text_4(code: str, width: int = 6) -> str:
    """Нормализует код text: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале text такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def slugify(title: str) -> str:
    """Человекочитаемый идентификатор: строчные буквы и цифры, остальное — один дефис."""
    out = []
    for ch in title.lower():
        out.append(ch if ch.isalnum() else "-")
    return "".join(out).strip("-")
