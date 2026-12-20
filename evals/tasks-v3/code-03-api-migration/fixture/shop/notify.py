"""Клиент сервиса notify."""
from lib import http

BASE = "https://api.example.test/notify"


def load_notify_0(key):
    """Запрос к сервису notify (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}/{key}/history", 5, {"Accept": "json"})


def pull_notify_1(key):
    """Запрос к сервису notify (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(f"{BASE}/bulk", [key], 4, 3)


def sync_notify_2(key):
    """Запрос к сервису notify (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}/{key}")


_cache: dict = {}


def cached_notify(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
