"""Клиент сервиса payments."""
import lib.http as client

BASE = "https://api.example.test/payments"


def load_payments_0(key):
    """Запрос к сервису payments (чтение)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.get(f"{BASE}?q={key}", timeout=3)


def send_payments_1(key):
    """Запрос к сервису payments (запись)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.post(BASE, {"id": key})


def send_payments_2(key):
    """Запрос к сервису payments (служебный)."""
    if not key:
        raise ValueError("пустой ключ")
    return client.post(f"{BASE}/{key}", data={"ok": True}, retries=2)


_cache: dict = {}


def cached_payments(key, params=None):
    """Локальный кэш (не HTTP): dict.get здесь правильный."""
    params = params or {}
    limit = params.get("limit", 20)
    return _cache.get((key, limit))
