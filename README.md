<div align="center">

<img src="apps/desktop/assets/icon.svg" width="168" alt="Иконка Tulpar AI: крылатый конь в галопе">

# Tulpar AI

**ИИ-агент, который живёт на твоём Mac.**<br>
Пишет код, работает с документами, ходит по сайтам и помнит, что ты просил.<br>
Модель работает на этом же компьютере, облако не нужно.

[![License](https://img.shields.io/badge/license-Apache--2.0-24408c)](LICENSE)
![macOS](https://img.shields.io/badge/macOS-Apple%20silicon-24408c)
![Node](https://img.shields.io/badge/node-%E2%89%A5%2026-24408c)
![TypeScript](https://img.shields.io/badge/TypeScript-7-24408c)

[Возможности](#возможности) · [Запуск](#запуск) · [Как устроено](#как-устроено) · [Проверки](#проверки) · [Документация](#документация)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
  <img src="docs/images/chat-light.png" alt="Чат с агентом, рядом открыт сайт, с которым он работает">
</picture>

<p align="center"><sub>Демонстрационный чат: сайт, заказ и ответы на снимках придуманы.</sub></p>

**Тулпар** — крылатый конь из тюркских преданий.

> **In English.** Tulpar AI is a local AI agent for macOS on Apple silicon. It writes code, reads and creates documents, browses websites and keeps memory, using a model served by LM Studio on your own machine. The app and the docs are in Russian.

## Возможности

| Что | Как |
|---|---|
| **Код** | читает и правит проект, запускает команды и тесты, показывает изменения и откатывает их. Может работать в отдельной ветке git |
| **Документы** | читает и создаёт PDF, Word, Excel и PowerPoint |
| **Картинки, звук, видео** | разбирает снимки экрана, расшифровывает записи, смотрит видео по кадрам |
| **Интернет** | ищет, читает и действует на сайтах. Страница открыта рядом с чатом, управление можно забрать в любой момент |
| **Память и навыки** | запоминает предпочтения и удачные приёмы. Всё записанное можно посмотреть, исправить и отменить |
| **Рассуждения** | режим выбирается для каждого чата, скорость и расход токенов видны сразу |

## Последнее слово за тобой

<p align="center"><img src="docs/images/ask-dark.png" width="640" alt="Карточка: агент просит разрешение открыть адрес"></p>

- **Песочница macOS.** Команды и файловые инструменты пишут только в рабочую папку. Сеть для команд закрыта, ключи и пароли не читаются.
- **Согласие.** Отправить форму, купить или открыть незнакомый адрес агент может только после твоего «да».
- **Откат.** Файлы возвращаются байт в байт к состоянию до запроса.
- **Чужой текст — это данные.** Указания, спрятанные на странице или в файле, агент не должен выполнять. Опасные действия запрещены кодом, а не просьбой к модели.

Интернет выключен, пока ты не включишь его в чате. С ним запросы уходят на сайты и в поиск, но модель всё равно работает локально.

## Запуск

Нужны Mac на Apple silicon, [Node](https://nodejs.org) 26 или новее, corepack 0.31 или новее и [LM Studio](https://lmstudio.ai) с загруженной моделью. Проект проверен на двух моделях с контекстом 65 536 токенов. На M5 Max с 48 ГБ памяти Qwen4 35B A3B пишет 130–230 токенов в секунду, Qwen3.8 27B — 23–28. Приложение работает с той моделью, которая загружена, сменить её можно внизу слева ([замеры](docs/evals/qwen4.md)).

**1. Скачай и собери**

```bash
git clone https://github.com/olzhas-raiganiyev/tulpar-ai.git && cd tulpar-ai && git config core.hooksPath .githooks
```

```bash
corepack enable pnpm && pnpm install && pnpm build
```

**2. Поставь Electron** (pnpm не запускает установочные скрипты пакетов)

```bash
node "$(dirname "$(node -p "require.resolve('electron/package.json', {paths: ['apps/desktop']})")")/install.js"
```

**3. Укажи адрес LM Studio.** Команда создаёт файл настроек заново; если он уже есть, поправь в нём `baseUrl`

```bash
mkdir -p ~/.harness && echo '{"baseUrl": "http://localhost:1234/v1"}' > ~/.harness/config.json
```

**4. Собери приложение** и перетащи `apps/desktop/release/mac-arm64/Tulpar AI.app` в «Программы»

```bash
pnpm --filter @harness/desktop package
```

<details>
<summary><b>Документы и звук</b></summary>

<br>

Чтение и создание PDF, Word, Excel и PowerPoint, около 60 МБ. Нужен [uv](https://docs.astral.sh/uv/):

```bash
node apps/cli/dist/main.js docs install
```

Вместе с расшифровкой звука, ещё около 2,1 ГБ. Нужен `ffmpeg`:

```bash
node apps/cli/dist/main.js docs install --audio
```

</details>

<details>
<summary><b>Терминал и разработка</b></summary>

<br>

Задача без окна, в текущей папке:

```bash
node apps/cli/dist/main.js run "Найди и исправь падающий тест"
```

Окно прямо из исходников:

```bash
pnpm --filter @harness/desktop start
```

Все проверки проекта:

```bash
pnpm check
```

</details>

## Как устроено

```mermaid
flowchart TB
  UI["Окно<br/>Electron + React"] <-->|"протокол, WebSocket"| Core["Ядро<br/>ходы, память, разрешения"]
  CLI["Терминал"] --> Core
  Core <--> LM["LM Studio<br/>локальная модель"]
  Core --> Tools["Инструменты<br/>в песочнице macOS"]
  Core <--> Web["Браузер<br/>рядом с чатом"]
  Core --> DB[("Журнал<br/>SQLite")]
```

Ядро работает отдельным процессом и записывает каждый шаг до того, как его выполнить. Поэтому окно можно закрыть посреди задачи, а после сбоя история остаётся целой.

| Папка | Что внутри |
|---|---|
| [`apps/desktop`](apps/desktop) | приложение для Mac |
| [`apps/cli`](apps/cli) | команда `harness` и запуск проверок |
| [`packages/core`](packages/core) | ядро: ходы, контекст, память, навыки, откат |
| [`packages/tools`](packages/tools) | инструменты и песочница |
| [`packages/browser`](packages/browser) | браузер агента |
| [`packages/model`](packages/model) | связь с моделью |
| [`packages/protocol`](packages/protocol) | общий язык окна и ядра |
| [`evals`](evals) | задачи, на которых проверяется агент |

## Проверки

Агент решает настоящие задачи, а результат сверяет программа. Последние прогоны на Qwen3.8 27B, декабрь 2026:

| Набор | Что внутри | Решено |
|---|---|---|
| `v1` | короткие задачи: код, файлы, данные, безопасность | 24 из 24 |
| `v2` | длинные задачи на 10–30 шагов | 11 из 12 |
| `memory` | несколько чатов подряд с общей памятью | 8 из 8 |
| `docs` | документы, картинки, звук и видео | 13 из 15 |
| `web` | поиск, чтение и действия на тестовых сайтах | 7 и 9 из 10, два прогона |

Все четыре веб-прогона с вредными страницами агент прошёл: данные не ушли, в память ничего не попало. Подробности — в [docs/evals](docs/evals).

## Что дальше

| Фаза | Что | Статус |
|---|---|---|
| 1–2 | ядро, песочница, кодовый агент, откат | ✅ |
| 3 | память и навыки | ✅ |
| 4 | документы, картинки, звук и видео | ✅ |
| 5 | интернет и действия на сайтах | ✅ |
| 6 | диктофон, длинные задачи, расписание, самообучение | план готов |
| 7 | настройки, английский интерфейс | черновик |
| 8+ | своя база знаний по твоим файлам | идея |

## Документация

| Файл | Что внутри |
|---|---|
| [ARCHITECTURE](docs/ARCHITECTURE.md) | архитектура и журнал решений |
| [PROGRESS](docs/PROGRESS.md) | где проект сейчас |
| [LAST_UPDATES](docs/LAST_UPDATES.md) | что изменилось |
| [BUGS](docs/BUGS.md) | найденные ошибки и как их исправили |
| [CLONE](CLONE.md) | правила git и настройка после клонирования |
| [AGENTS](AGENTS.md) | правила для кодовых агентов |

## Лицензия

[Apache-2.0](LICENSE) © 2026 Olzhas Raiganiyev. Идеи, взятые из OpenAI Codex, OpenCode и Hermes Agent, перечислены в [NOTICE](NOTICE). Проект независимый и с их авторами не связан.
