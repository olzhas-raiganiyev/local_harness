"""Клиент сервиса reviews."""
from lib import http

BASE = "https://api.example.test/reviews"


def load_reviews_0(key):
    """Запрос к сервису reviews (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(BASE, {"id": key})


def load_reviews_1(key):
    """Запрос к сервису reviews (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(f"{BASE}/{key}", data={"ok": True}, retries=2)


def pull_reviews_2(key):
    """Запрос к сервису reviews (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    resp = http.post(
        f"{BASE}/{key}/cancel",
        {"reason": "user"},
        timeout=7,
        retries=1,
    )
    return resp


_cache: dict = {}


def cached_reviews(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
