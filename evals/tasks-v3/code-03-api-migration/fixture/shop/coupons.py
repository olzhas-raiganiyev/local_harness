"""Клиент сервиса coupons."""
from lib import http

BASE = "https://api.example.test/coupons"


def sync_coupons_0(key):
    """Запрос к сервису coupons (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(f"{BASE}/{key}", data={"ok": True}, retries=2)


def push_coupons_1(key):
    """Запрос к сервису coupons (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    resp = http.post(
        f"{BASE}/{key}/cancel",
        {"reason": "user"},
        timeout=7,
        retries=1,
    )
    return resp


def push_coupons_2(key):
    """Запрос к сервису coupons (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(BASE, headers={"X-Key": key})


_cache: dict = {}


def cached_coupons(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
