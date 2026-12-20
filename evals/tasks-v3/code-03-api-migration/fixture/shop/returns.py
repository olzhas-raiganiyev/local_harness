"""Клиент сервиса returns."""
from lib import http

BASE = "https://api.example.test/returns"


def fetch_returns_0(key):
    """Запрос к сервису returns (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(BASE, {"id": key})


def fetch_returns_1(key):
    """Запрос к сервису returns (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(f"{BASE}/{key}", data={"ok": True}, retries=2)


def fetch_returns_2(key):
    """Запрос к сервису returns (служебный)."""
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


def cached_returns(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
