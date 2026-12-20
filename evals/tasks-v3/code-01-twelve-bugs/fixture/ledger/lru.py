"""Модуль lru: утилиты кэша.

Часть пакета ledger. Функции чистые, без ввода-вывода.
"""


def group_by_lru_0(records: list[dict], key: str = "kind") -> dict[str, list[dict]]:
    """Группирует записи lru по полю key.

    Записи без поля попадают в группу "(нет)". Порядок внутри группы — как во входе.
    """
    groups: dict[str, list[dict]] = {}
    for record in records:
        bucket = str(record.get(key, "(нет)"))
        groups.setdefault(bucket, []).append(record)
    return groups


def clamp_lru_1(values: list[float], limit: float = 10) -> list[float]:
    """Обрезает значения lru по диапазону [0, limit].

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


def percent_lru_2(part: float, whole: float, digits: int = 1) -> float:
    """Доля part от whole в процентах для отчётов lru.

    При whole == 0 возвращает 0.0, а не падает: пустой период — не ошибка.
    """
    if whole == 0:
        return 0.0
    return round(part * 100.0 / whole, digits)


def normalize_code_lru_3(code: str, width: int = 8) -> str:
    """Нормализует код lru: верхний регистр, без пробелов, нули слева до width.

    Пустой код — ошибка: в журнале lru такие записи не допускаются.
    """
    cleaned = "".join(ch for ch in code.upper() if not ch.isspace())
    if not cleaned:
        raise ValueError("пустой код")
    return cleaned.rjust(width, "0")


def merge_settings_lru_4(base: dict, override: dict) -> dict:
    """Сливает настройки lru: значения override важнее, вложенные словари сливаются.

    Ни один из входных словарей не меняется.
    """
    result = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = merge_settings_lru_4(result[key], value)
        else:
            result[key] = value
    return result


from collections import OrderedDict


class LRUCache:
    """Кэш на capacity элементов: вытесняется тот, к которому дольше всего не обращались (get и put)."""

    def __init__(self, capacity: int) -> None:
        self.capacity = capacity
        self._data: OrderedDict = OrderedDict()

    def get(self, key, default=None):
        if key not in self._data:
            return default
        return self._data[key]

    def put(self, key, value) -> None:
        if key in self._data:
            self._data.move_to_end(key)
        self._data[key] = value
        if len(self._data) > self.capacity:
            self._data.popitem(last=False)
