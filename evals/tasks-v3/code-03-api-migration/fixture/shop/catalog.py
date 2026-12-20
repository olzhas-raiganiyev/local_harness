"""Клиент сервиса catalog."""
from lib import http

BASE = "https://api.example.test/catalog"


def push_catalog_0(key):
    """Запрос к сервису catalog (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}/{key}")


def sync_catalog_1(key):
    """Запрос к сервису catalog (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}?q={key}", timeout=3)


def pull_catalog_2(key):
    """Запрос к сервису catalog (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(BASE, {"id": key})


_cache: dict = {}


def cached_catalog(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
