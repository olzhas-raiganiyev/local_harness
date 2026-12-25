# local_harness

Локальный агентный харнесс для macOS на Apple silicon: чат, кодовый агент, документы, браузер и самообучающаяся память. Работает на локальной LLM через LM Studio, без облака.

> Статус: **фазы 1–5 завершены** — кодовый агент в песочнице с откатом, память и навыки, документы, картинки, звук и видео, интернет и действия на сайтах с твоего согласия, приложение для Mac.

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

Нужны Node ≥ 26 и corepack ≥ 0.31 (`npm install -g corepack@latest`).

```bash
git clone https://github.com/olzhas-raiganiyev/local_harness.git && cd local_harness && git config core.hooksPath .githooks
```

```bash
corepack enable pnpm && pnpm install && pnpm build
```

```bash
pnpm check
```

```bash
node apps/cli/dist/main.js --version
```

Запуск агента (LM Studio с загруженной моделью; свой порт — через `HARNESS_BASE_URL`):

```bash
HARNESS_BASE_URL=http://localhost:1234/v1 node apps/cli/dist/main.js run "Найди и исправь падающий тест"
```

Чат (Electron; демон запустится сам, бинарник Electron — см. CLONE.md):

```bash
HARNESS_BASE_URL=http://localhost:1234/v1 pnpm --filter @harness/desktop start
```

Приложение для Mac (`Local Harness.app`, D-059): собрать, адрес LM Studio записать один раз в `~/.harness/config.json` — приложение из Dock не видит переменных окружения терминала:

```bash
pnpm --filter @harness/desktop package
```

```bash
echo '{"baseUrl": "http://localhost:1234/v1"}' > ~/.harness/config.json
```

Готовое приложение — `apps/desktop/release/mac-arm64/Local Harness.app`; перетащи его в «Программы». Node и монорепо ему не нужны: демон запускается встроенным в приложение Node.

Прогон набора evals:

```bash
node apps/cli/dist/main.js eval --effort none
```
