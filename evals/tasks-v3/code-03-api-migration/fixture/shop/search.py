"""Клиент сервиса search."""
import lib.http as client

BASE = "https://api.example.test/search"


def fetch_search_0(key):
    """Запрос к сервису search (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.get(BASE, headers={"X-Key": key})


def load_search_1(key):
    """Запрос к сервису search (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.get(f"{BASE}/{key}/history", 5, {"Accept": "json"})


def load_search_2(key):
    """Запрос к сервису search (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.post(f"{BASE}/bulk", [key], 4, 3)


_cache: dict = {}


def cached_search(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
