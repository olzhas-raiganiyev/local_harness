"""HTTP-клиент. Версия 2.0: единая функция request, см. CHANGELOG.md."""

_transport = None  # подменяется в тестах и при запуске приложения


def request(method, url, *, body=None, timeout_s=10.0, retry=0, headers=None):
    """Единая точка запросов (2.0)."""
    if _transport is None:
        raise RuntimeError("транспорт не настроен")
    return _transport(method, url, body=body, timeout_s=timeout_s, retry=retry, headers=headers or {})
# ── устаревший API 1.x: удалить после миграции всех вызовов ──
def get(url, timeout=10, headers=None):
    return request("GET", url, timeout_s=timeout, headers=headers)


def post(url, data=None, timeout=10, retries=0, headers=None):
    return request("POST", url, body=data, timeout_s=timeout, retry=retries, headers=headers)
