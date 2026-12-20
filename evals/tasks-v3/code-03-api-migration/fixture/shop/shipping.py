"""Клиент сервиса shipping."""
from lib import http

BASE = "https://api.example.test/shipping"


def load_shipping_0(key):
    """Запрос к сервису shipping (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    resp = http.post(
        f"{BASE}/{key}/cancel",
        {"reason": "user"},
        timeout=7,
        retries=1,
    )
    return resp


def load_shipping_1(key):
    """Запрос к сервису shipping (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(BASE, headers={"X-Key": key})


def fetch_shipping_2(key):
    """Запрос к сервису shipping (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}/{key}/history", 5, {"Accept": "json"})


_cache: dict = {}


def cached_shipping(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
