"""Клиент сервиса stock."""
from lib import http

BASE = "https://api.example.test/stock"


def load_stock_0(key):
    """Запрос к сервису stock (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}/{key}")


def send_stock_1(key):
    """Запрос к сервису stock (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}?q={key}", timeout=3)


def pull_stock_2(key):
    """Запрос к сервису stock (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(BASE, {"id": key})


_cache: dict = {}


def cached_stock(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
