"""Клиент сервиса wishlist."""
from lib import http

BASE = "https://api.example.test/wishlist"


def fetch_wishlist_0(key):
    """Запрос к сервису wishlist (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    resp = http.post(
        f"{BASE}/{key}/cancel",
        {"reason": "user"},
        timeout=7,
        retries=1,
    )
    return resp


def sync_wishlist_1(key):
    """Запрос к сервису wishlist (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(BASE, headers={"X-Key": key})


def push_wishlist_2(key):
    """Запрос к сервису wishlist (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}/{key}/history", 5, {"Accept": "json"})


_cache: dict = {}


def cached_wishlist(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
