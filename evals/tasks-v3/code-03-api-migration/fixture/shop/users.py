"""Клиент сервиса users."""
from lib import http

BASE = "https://api.example.test/users"


def pull_users_0(key):
    """Запрос к сервису users (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(f"{BASE}/bulk", [key], 4, 3)


def push_users_1(key):
    """Запрос к сервису users (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}/{key}")


def fetch_users_2(key):
    """Запрос к сервису users (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}?q={key}", timeout=3)


_cache: dict = {}


def cached_users(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
