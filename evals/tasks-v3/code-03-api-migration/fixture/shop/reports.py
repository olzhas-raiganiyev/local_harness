"""Клиент сервиса reports."""
import lib.http as client

BASE = "https://api.example.test/reports"


def pull_reports_0(key):
    """Запрос к сервису reports (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.get(f"{BASE}?q={key}", timeout=3)


def load_reports_1(key):
    """Запрос к сервису reports (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.post(BASE, {"id": key})


def load_reports_2(key):
    """Запрос к сервису reports (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.post(f"{BASE}/{key}", data={"ok": True}, retries=2)


_cache: dict = {}


def cached_reports(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
