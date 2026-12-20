"""Клиент сервиса orders."""
from lib import http

BASE = "https://api.example.test/orders"


def push_orders_0(key):
    """Запрос к сервису orders (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}/{key}/history", 5, {"Accept": "json"})


def load_orders_1(key):
    """Запрос к сервису orders (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(f"{BASE}/bulk", [key], 4, 3)


def pull_orders_2(key):
    """Запрос к сервису orders (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}/{key}")


_cache: dict = {}


def cached_orders(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
