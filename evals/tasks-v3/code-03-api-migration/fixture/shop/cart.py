"""Клиент сервиса cart."""
from lib import http

BASE = "https://api.example.test/cart"


def fetch_cart_0(key):
    """Запрос к сервису cart (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(f"{BASE}/{key}", data={"ok": True}, retries=2)


def pull_cart_1(key):
    """Запрос к сервису cart (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    resp = http.post(
        f"{BASE}/{key}/cancel",
        {"reason": "user"},
        timeout=7,
        retries=1,
    )
    return resp


def send_cart_2(key):
    """Запрос к сервису cart (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(BASE, headers={"X-Key": key})


_cache: dict = {}


def cached_cart(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
