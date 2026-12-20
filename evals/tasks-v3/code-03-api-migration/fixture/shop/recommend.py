"""Клиент сервиса recommend."""
from lib import http

BASE = "https://api.example.test/recommend"


def push_recommend_0(key):
    """Запрос к сервису recommend (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.post(f"{BASE}/bulk", [key], 4, 3)


def pull_recommend_1(key):
    """Запрос к сервису recommend (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}/{key}")


def send_recommend_2(key):
    """Запрос к сервису recommend (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return http.get(f"{BASE}?q={key}", timeout=3)


_cache: dict = {}


def cached_recommend(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
