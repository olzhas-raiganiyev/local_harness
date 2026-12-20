# lib.http — CHANGELOG

## 2.0
Единая функция `request(method, url, *, body=None, timeout_s=10.0, retry=0, headers=None)`.
Старые `get` и `post` (1.x) объявлены устаревшими и будут удалены.

| 1.x | 2.0 |
|---|---|
| `get(url, timeout=10, headers=None)` | `request("GET", url, timeout_s=timeout, headers=headers)` |
| `post(url, data=None, timeout=10, retries=0, headers=None)` | `request("POST", url, body=data, timeout_s=timeout, retry=retries, headers=headers)` |

Внимание: в 1.x `timeout` и `retries` можно было передавать позиционно.
