"""Клиент сервиса analytics."""
import lib.http as client

BASE = "https://api.example.test/analytics"


def sync_analytics_0(key):
    """Запрос к сервису analytics (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.get(BASE, headers={"X-Key": key})


def push_analytics_1(key):
    """Запрос к сервису analytics (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.get(f"{BASE}/{key}/history", 5, {"Accept": "json"})


def fetch_analytics_2(key):
    """Запрос к сервису analytics (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.post(f"{BASE}/bulk", [key], 4, 3)


_cache: dict = {}


def cached_analytics(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
