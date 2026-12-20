"""Модуль kvparse: утилиты настроек.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def normalize_code_kvparse_0(code: str, width: int = 3) -> str:
    """Нормализует код kvparse: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале kvparse такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def group_by_kvparse_1(records: list[dict], key: str = "kind") -> dict[str, list[dict]]:
    """Группирует записи kvparse по полю key.

    Записи без поля попадают в группу "(нет)". Порядок внутри группы — как во входе.
    """
    groups: dict[str, list[dict]] = {}
    for record in records:
        bucket = str(record.get(key, "(нет)"))
        groups.setdefault(bucket, []).append(record)
    return groups


def clamp_kvparse_2(values: list[float], limit: float = 10) -> list[float]:
    """Обрезает значения kvparse по диапазону [0, limit].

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


def percent_kvparse_3(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов kvparse.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


def top_n_kvparse_4(counts: dict[str, int], n: int = 8) -> list[tuple[str, int]]:
    """Первые n пар (ключ, счётчик) kvparse по убыванию счётчика, при равенстве — по ключу."""
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return ordered[:n]


def parse_kv(text: str) -> dict[str, str]:
    """Разбирает строку вида "a=1; b=2". Значение может само содержать "="."""
    result: dict[str, str] = {}
    for part in text.split(";"):
        part = part.strip()
        if not part:
            continue
        key, value = part.split("=")
        result[key.strip()] = value.strip()
    return result
