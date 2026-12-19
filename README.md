# local_harness

Локальный агентный харнесс для macOS на Apple silicon: чат, кодовый агент, документы, браузер и самообучающаяся память. Работает на локальной LLM через LM Studio, без облака.

> Статус: **фаза 0 — замеры**. Кода пока нет.

## Карта документации

| Файл | Что внутри |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | архитектура, стек, модели, журнал решений |
| [docs/PROGRESS.md](docs/PROGRESS.md) | roadmap и текущий шаг |
| [docs/LAST_UPDATES.md](docs/LAST_UPDATES.md) | что изменилось |
| [docs/BUGS.md](docs/BUGS.md) | баги и как их решали |
| [CLONE.md](CLONE.md) | правила git и настройка после клонирования |
| [AGENTS.md](AGENTS.md) | правила для кодовых агентов |
| [features.json](features.json) | фичи по фазам и их статус |

Лицензия: [Apache-2.0](LICENSE). Атрибуция идей: [NOTICE](NOTICE).

## Быстрый старт

```bash
git clone https://github.com/olzhas-raiganiyev/local_harness.git && cd local_harness && git config core.hooksPath .githooks
```
