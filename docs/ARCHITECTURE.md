# ARCHITECTURE — local_harness

> Живой документ, главный в репозитории. Обновляется при **каждом** изменении архитектуры, стека, инструментов, навыков или протокола.
> Последнее обновление: **2026-12-20**, фаза 1 завершена (P1-07: демон и Electron-чат).

## 1. Суть проекта

Локальный desktop-харнесс уровня Codex app / Claude Cowork, который работает на локальной LLM через LM Studio. Цель — открытый проект, которым может пользоваться любой владелец Mac на Apple silicon.

**Главный принцип:** слабости маленькой модели компенсирует архитектура. Каждая «подпорка» — это **флаг**, а не жёсткий код. При смене модели флаги выключают по данным evals, ядро не переписывают.

| Подпорка | Зачем | Флаг (план) |
|---|---|---|
| Ремонт tool calls | Модель печатает вызов текстом вместо настоящего вызова | `repair.toolCalls` |
| ≤10 ядровых инструментов + отложенная загрузка | Точность выбора инструмента у ~3B активных | `tools.deferred` |
| Замороженный префикс промпта | Prefill дорог: ~18 с на 37K токенов | `context.frozenPrefix` |
| Ранняя компакция (~60% окна) | Окно 32–64K вместо 1M | `context.compactAt` |
| «Сначала прочитай память» в промпте | Слабые модели сами память не используют | `memory.readFirst` |
| Pending-очередь для самообучения | Защита памяти от отравления | `memory.pendingOnly` |
| Отдельный скептичный evaluator | Модели перехваливают свою работу | `eval.reviewer` |

## 2. Статус реализации

| Слой | Пакет | Статус |
|---|---|---|
| Документация и git-правила | `docs/`, `CLONE.md`, `.githooks/` | ✅ готово |
| Лицензия | `LICENSE` (Apache-2.0), `NOTICE` | ✅ готово |
| Монорепо | pnpm + Turborepo + TS 7 + Vitest + Biome, `scripts/check-layers.mjs` (ADR-0001) | ✅ готово |
| Замеры (фаза 0) | `evals/` (probe, мини-агент, v1 — 24 задачи, v2 — 12 длинных, v3 — 6 на 30+ шагов), `docs/evals/phase0.md`, `docs/evals/v2.md` | 🟨 в работе: qwen3.8-27b — v1 24/24, v2 12/12; Qwen4 — после фазы 2 или 3 |
| Протокол UI↔ядро | `packages/protocol` | ✅ P1-03: zod-схемы, JSON Schema, 26 контрактных тестов (ADR-0002) |
| Модельный слой | `packages/model` | ✅ P1-02: Chat Completions, стрим, повторы, discovery, ремонт вызовов, профили (§15) |
| Ядро `harnessd` | `packages/core` | ✅ P2-01: `AGENTS.md`/`CLAUDE.md`, замороженный снимок и дельты (§16). P1-04: SQLite-журнал, inbox, durable runner, recovery, одобрения; тест kill -9 (ADR-0003, §16). `openHarness` (P1-06). P1-07: сервер JSON-RPC по WebSocket, демон, `ApprovalBroker` (ADR-0004, §18) |
| Инструменты | `packages/tools` | ✅ P1-05: 8 ядровых инструментов, Seatbelt для bash, сброс длинного вывода в файл (§6) |
| Песочница | Seatbelt в `packages/tools`; воркер и правила — P2-04 | 🟨 фаза 2 (`docs/plans/phase2.md`) |
| Память и навыки | `packages/memory` | ⬜ план |
| MCP-хост | `packages/mcp-host` | ⬜ план |
| Браузер | `packages/browser` | ⬜ план |
| Desktop UI | `apps/desktop` | ✅ P1-07: Electron 45 + React 19 + Vite 8; стриминг, карточки инструментов и правок, одобрения, переподключение с replay (§18) |
| CLI | `apps/cli` | ✅ P1-06: `harness run`, `harness eval` (грейдеры на TS, самопроверка 24/24), §17 |
| Python-сайдкар | `sidecars/py-capabilities` | ⬜ план |

Легенда: ✅ готово · 🟨 в работе · ⬜ план · ⛔ отменено

## 3. Целевая схема

```
┌──────────────────── Electron (renderer: React + TS) ─────────────────────┐
│ Сессии │ Чат-таймлайн │ Review/diff │ Файлы/превью │ Терминал │ Браузер │ Память │
└───────────────┬──────────────────────────────────────────────────────────┘
                │ JSON-RPC 2.0 / WebSocket: Thread·Turn·Item, approvals, replay(seq)
┌───────────────▼─────────────── harnessd (Node, TypeScript) ──────────────┐
│ Session store (SQLite: events, items, FTS5) │ Durable step runner          │
│ Context manager (prefix, компакция)         │ Permission engine (rules)    │
│ Tool registry: core tools │ MCP host │ Skills │ Memory svc │ Idle scheduler │
└──┬────────────────┬──────────────────┬──────────────────┬────────────────┘
   │                │                  │                  │
LM Studio        Seatbelt /         py-sidecar (uv)     Playwright ⇄ CDP ⇄
:1234 + токен    Apple container    MCP: docs, audio,   WebContentsView
(Ollama — запас) + git worktrees    video, OCR          (видимый браузер)
```

Правило слоёв: UI импортирует только `protocol`, никогда `core`. Ядро ничего не знает об Electron.

## 4. Слои: решения и откуда идея

| Слой | Решение | Источник идеи |
|---|---|---|
| UI | Electron + React + TS, xterm.js + node-pty | Codex app, Hermes Desktop (CDP к видимому браузеру) |
| Протокол | JSON-RPC 2.0 по WebSocket, Thread → Turn → Item, approvals от сервера | Codex App Server |
| Надёжность протокола | Durable-лог событий, `thread/events {after: seq}` | OpenCode V2 |
| Цикл агента | Durable step runner: inbox, persist-before-execute, `running → failed` после падения, лимит шагов | OpenCode V2 |
| Модель | `ModelClient`: Chat Completions основной; Responses и Anthropic `/v1/messages` вторичные | Hermes, OpenCode |
| Инструменты | ~10 ядровых, остальное через `tool_search`; каналы `content`/`metadata`/`output`; обрезка голова + хвост | Claude Code, OpenCode |
| Песочница | 3 кольца: правила allow/ask/deny → Seatbelt на каждый bash → Apple `container` | Codex, Claude Code, Cowork |
| Контекст | Замороженный префикс, двухфазная компакция, резерв ≥16K | Codex, Hermes, OpenCode |
| Память | 4 уровня: горячая (USER/MEMORY.md), эпизодическая (FTS5), тематическая (`memory/`), процедурная (SKILL.md) | Hermes + Anthropic dreaming |
| Мультимодальность | Изображения в VLM, видео через ffmpeg, речь через mlx-whisper | — |
| Браузер | Playwright по CDP, accessibility-снимки, 7 инструментов | Playwright MCP |
| Документы | Python-сайдкар как MCP-сервер, свои навыки docx/pptx/xlsx/pdf | Anthropic Skills (паттерн, не код) |
| Хранение | SQLite `~/.harness/state.db`, экспорт JSONL, теневой git для отката | OpenCode, Claude Code |

## 5. Окружение и модели (замерено 2026-12-20)

| Параметр | Значение |
|---|---|
| Машина | Apple M5 Max, **48 ГБ** RAM |
| macOS | 26.5.1 |
| `iogpu.wired_limit_mb` | 0 (системный дефолт; лимит GPU ≈ ¾ RAM ≈ 36 ГБ — проверить в фазе 0) |
| LM Studio | сервер `http://localhost:1235/v1`, движок `mlx-llm`, **авторизация выключена** (надо включить) |

| Модель в LM Studio | Тип | На диске | Роль |
|---|---|---|---|
| `qwen/qwen4-35b-a3b` | MoE, ~3B активных, MLX 4-bit | 32,15 ГБ | целевая основная; пока не загружается (мало памяти) |
| `qwen/qwen3.8-27b` | dense, MLX 6-bit | 22,81 ГБ | **текущая рабочая модель** (D-011) |
| `text-embedding-nomic-embed-text-v1.5` | эмбеддинги | 84 МБ | гибридный поиск памяти (уровень B), позже |

⚠️ Вес Qwen4 (32,15 ГБ, MLX 4-bit) больше, чем в исследовании (~28,3 GiB для NVFP4). Пока загружена qwen3.8 с контекстом 140K и 4 слотами, Qwen4 не помещается.

**Замеры qwen3.8-27b** (подробно: `docs/evals/phase0.md`):

| Метрика | Значение |
|---|---|
| Генерация | ~40 ток/с (reasoning `none`) |
| Prefill | ~1 000 ток/с → 32K без кэша ≈ 30 с |
| Кэш префикса | повтор префикса в 6,5 раза быстрее |
| Tool calling (8 простых задач) | 8/8, фальшивых вызовов 0 (`none` и `low`) |
| Набор из 24 многошаговых задач | 24/24, валидных вызовов 100%, фальшивых 0, ~26 с на задачу |
| Память под нагрузкой | wired ~26 ГБ, свободно ~33% |

**Параметры модели для харнесса:** `reasoning_effort: none` для механических шагов, `low` и выше — для планирования (значение `off` API отвергает, BUG-002). Целевая загрузка: 1 слот, контекст 32–64K.

## 6. Инструменты агента (`@harness/tools`, P1-05)

Ядровые 8, фиксированный порядок (кэш префикса). Имена — те, что дали 24/24 и 100% валидных вызовов в фазе 0 (D-028).

| # | Инструмент | Назначение | Каналы для UI (`metadata`) |
|---|---|---|---|
| 1 | `read_file` | строки с номерами, `offset`/`limit`, подсказка «дальше: offset=N»; бинарные распознаются | `lines`, `from`, `to` |
| 2 | `write_file` | создать/перезаписать, папки создаются | `fileChanges` с unified diff |
| 3 | `edit_file` | точная замена; при 0/2+ совпадениях — номера строк и подсказка; `replace_all`; фрагмент после правки | `fileChanges` с diff |
| 4 | `list_dir` | папки с `/`, ссылки с `@`, до 500 записей | `entries` |
| 5 | `glob` | рекурсивная маска, без `node_modules`/`.git`/`.venv`/`dist` | `count` |
| 6 | `grep` | ripgrep, если есть, иначе системный `grep -rE` (BUG-009) | `matches`, `engine` |
| 7 | `bash` | новый shell на вызов в Seatbelt, таймаут 120 с (до 600), убивается вся группа процессов, живой вывод | `exitCode`, `durationMs`, `timedOut`, `sandbox` |
| 8 | `todo` | план задачи: весь список каждый раз, ровно один шаг в работе | `todos` |

Позже: `ask_user` (P2-07, вместе с режимом plan), `task` (P2-08), `web_fetch` (фаза 5, вместе с политикой сети), память и навыки (фаза 3), браузер (фаза 5), сайдкар (фаза 4).

| Правило | Как сделано |
|---|---|
| Граница папки | `Workspace`: всё внутри `cwd` треда; `..`, абсолютные пути наружу, симлинки наружу и `~` — ошибка |
| Пути | в описаниях — абсолютные; относительный путь принимается и считается от `cwd` (D-031) |
| Схемы | zod → JSON Schema (`toolSchema`), без `$schema` и шумных границ; лишние поля запрещены (D-030) |
| Ошибки | `ToolError` → `isError: true`, текст для модели + пример вызова; не traceback |
| Длинный вывод | голова + хвост в пределах лимита (`truncateToFit`), полный текст — в `spillDir`, путь в подсказке, `read_file` может его прочитать |
| Примеры | 1–2 примера в каждом описании |
| Одобрения | хук `approval` в `createToolHost`; правила allow/ask/deny — P2-04 |

## 7. Навыки (skills)

Формат — открытый стандарт Agent Skills (`SKILL.md`: When to Use / Procedure / Pitfalls / Verification).

| Навык | Статус |
|---|---|
| `skills/docx`, `pptx`, `xlsx`, `pdf` | ⬜ план, фаза 4 (пишем свои, код Anthropic не копируем) |

## 8. Протокол (реализован, ADR-0002)

JSON-RPC 2.0 по WebSocket (`127.0.0.1`, одноразовый тикет из `~/.harness/daemon.json`). Версия протокола `0.2.0` (0.2.0 — элемент `instructions`, P2-01). Сервер — `RpcServer` в core, клиент — `RpcClient` в protocol (без Node и DOM, транспорт любой).

| Метод / событие | Направление | Тип |
|---|---|---|
| `thread/start · resume · fork · archive · list` | клиент → сервер | запрос |
| `turn/start {mode: steer\|queue}` → сразу `{turnId}` · `turn/interrupt` | клиент → сервер | запрос |
| `thread/events {after: seq}` → `{events, syncSeq}` | клиент → сервер | replay |
| `thread/event` (с `seq`, пишется в журнал) | сервер → клиент | уведомление |
| `item/delta` (без `seq`, не пишется) | сервер → клиент | уведомление |
| `approval/request` → `accept · acceptForSession · decline · cancel` | сервер → клиент | запрос, ход на паузе |

Типы Item: `userMessage`, `agentMessage`, `reasoning`, `toolCall` (каналы `content`/`metadata`, флаг `repaired`), `fileChange`, `approvalRequest`, `compaction`, `instructions` (`snapshot` — замороженный контекст сессии, `update` — изменения инструкций; файлы с SHA-256).
Схемы — zod 4 (`packages/protocol/src`). JSON Schema: `packages/protocol/schema/protocol.schema.json`, тест следит за её актуальностью.

## 9. Хранилище (реализовано, ADR-0003)

`~/.harness/state.db` (`$HARNESS_HOME`), node:sqlite, WAL, `synchronous=FULL`, версия схемы в `PRAGMA user_version`.

| Таблица | Что хранит | Роль |
|---|---|---|
| `events` | durable-события, `(thread_id, seq)` | append-only журнал, источник replay |
| `threads` | тред + `last_seq` | проекция |
| `turns` | ход и статус `queued/running/completed/interrupted/failed` | проекция |
| `inbox` | входящие промпты (`queue`/`steer`), `consumed_at` | durable inbox |
| `items` | элементы хода + `step` (шаг модели) + `done` | проекция, из неё пересобирается промпт |

План: `fts_messages` (FTS5, P3-01), `memory_ledger` (P3), `automations` (P6). Отдельной `tool_calls` нет: вызовы — элементы `toolCall` (D-023).

## 10. Безопасность

| Уровень | Мера | Статус |
|---|---|---|
| Репозиторий | `.gitignore`: секреты, `.local/`, базы, модели, результаты evals | ✅ |
| Репозиторий | `pre-commit`: блок секретов, баз, весов; gitleaks, если установлен | ✅ |
| Репозиторий | `commit-msg`: автор — только владелец, без соавторства ИИ | ✅ |
| Рантайм | Токен LM Studio в macOS Keychain, не в конфиге | ⬜ |
| Рантайм | Seatbelt: запись только в workspace, сеть закрыта, секреты не читаются, `.git` только для чтения | 🟨 `bash` в `@harness/tools` (тесты на запись, сеть, секреты, чтение home); `.git` ro, правила и воркер — P2-04 |
| Рантайм | Чтение в `bash`: содержимое `/Users` и `$HOME` закрыто, открыты рабочая папка и тулчейны (`HOME_READ_ALLOW`), `stat` разрешён; секреты закрыты последним правилом. Запись — рабочая папка и temp пользователя (BUG-010) | ✅ |
| Рантайм | MCP и сайдкар тоже в песочнице | ⬜ |
| Рантайм | Недоверенный контент (веб, PDF) не пишет в память напрямую, только через pending | ⬜ |
| Рантайм | Проектные хуки и навыки работают только после «доверяю этой папке» | ⬜ |
| Рантайм | `AGENTS.md`/`CLAUDE.md` читаются без «доверяю папке» (как в Codex и OpenCode): чужой репозиторий может подсунуть инструкции. Держат песочница и одобрения; доверие папке — вместе с хуками | 🟨 P2-01 |

## 11. Инструменты разработки

| Инструмент | Версия | Статус |
|---|---|---|
| Node | 26.13.0 | ✅ |
| uv | 0.13.7 | ✅ |
| Python | 3.15.0 | ✅ |
| ripgrep | — (в shell `rg` — функция приложения Claude, BUG-009) | ⬜ рекомендован `brew install ripgrep`; без него `grep` работает через `/usr/bin/grep` |
| ffmpeg | 9.0.2 | ✅ |
| LM Studio CLI `lms` | есть | ✅ |
| pnpm | 12.30.1 (corepack 0.37, версия закреплена в `package.json`) | ✅ |
| Turborepo | 2.11.17 | ✅ |
| TypeScript | 7.1.2 | ✅ |
| Vitest | 5.1.2 | ✅ |
| Biome | 2.6.11 | ✅ |
| gitleaks | — | ❌ рекомендован для pre-commit |
| Apple `container` | — | ❌ нужен в фазе 6 |

## 12. Журнал архитектурных решений

| ID | Дата | Решение | Статус |
|---|---|---|---|
| D-001 | 2026-12-20 | Свой тонкий демон на TS, чужие харнессы не форкаем, берём идеи | принято (исследование) |
| D-002 | 2026-12-20 | Chat Completions — основной протокол модели | принято (исследование) |
| D-003 | 2026-12-20 | Electron, а не Tauri (CDP к видимому браузеру) | принято (исследование) |
| D-004 | 2026-12-20 | Фаза 0 (замеры) до первой строки UI | принято (исследование) |
| D-005 | 2026-12-20 | Логи проекта в `docs/`, git-правила в `CLONE.md`, хуки в `.githooks/` | принято |
| D-006 | 2026-12-20 | Вторая модель — `qwen3.8-27b` (dense) вместо Muse Glimmer 30B из исследования | принято (см. D-011) |
| D-007 | 2026-12-20 | Исходное исследование хранится в `.local/research/`, вне git | принято (владелец) |
| D-008 | 2026-12-20 | Лицензия Apache-2.0 + `NOTICE` с атрибуцией идей | принято (владелец) |
| D-009 | 2026-12-20 | Автор коммитов — GitHub noreply владельца, личная почта скрыта | принято (владелец) |
| D-010 | 2026-12-20 | Делаем под macOS, но платформенные части за интерфейсами (см. §14) | принято (владелец) |
| D-011 | 2026-12-20 | Пока Qwen4 не помещается в память, рабочая модель — `qwen3.8-27b` | принято (владелец) |
| D-012 | 2026-12-20 | Base URL модели и токен только из конфига и env (`HARNESS_BASE_URL`, `LMSTUDIO_API_KEY`), без хардкода порта | принято |
| D-013 | 2026-12-20 | В фазе 0 evals гоняет мини-агент на Python (`evals/runner`, harness-zero); с фазы 1 его заменит `harness eval` из `apps/cli` | выполнено в P1-06 (D-033) |
| D-014 | 2026-12-20 | Профиль Seatbelt: запись только в workspace, сеть закрыта, чтение `~/.ssh`, `~/.aws`, `gh`, Keychain запрещено. Проверено на macOS 26.5 | заменено D-036 |
| D-015 | 2026-12-20 | `node:sqlite` вместо better-sqlite3 (SQLite 3.54, FTS5, без нативной сборки) | принято (владелец), ADR-0001 |
| D-016 | 2026-12-20 | Сборка `tsc → dist` (TypeScript 7.1), а не запуск .ts напрямую | принято (владелец), ADR-0001 |
| D-017 | 2026-12-20 | pnpm + Turborepo | принято (владелец), ADR-0001 |
| D-018 | 2026-12-20 | Пакеты фазы 1: protocol, model, tools, core, cli. Остальные (sandbox, memory, mcp-host, browser, ui-kit, desktop) создаются в своей фазе, пустые заглушки заранее не нужны | принято |
| D-019 | 2026-12-20 | Клиент модели на встроенном `fetch` без SDK; повторы только до начала ответа; `chat()` = дочитанный `stream()` (один путь кода) | принято |
| D-020 | 2026-12-20 | Профили моделей пока в TS (`profiles.ts`, типизированы), а не YAML в `profiles/`, как в исследовании. Вынести в файлы, когда понадобятся пользовательские профили | принято |
| D-021 | 2026-12-20 | Одобрения — один метод `approval/request` с `action.kind`, а не отдельный метод на каждый тип, как у Codex | принято (ADR-0002) |
| D-022 | 2026-12-20 | JSON Schema протокола коммитится; тест падает, если она отстала от zod-схем | принято (ADR-0002) |
| D-023 | 2026-12-20 | Вызовы инструментов хранятся в `items` (тип `toolCall`), отдельной таблицы `tool_calls` нет | принято (ADR-0003) |
| D-024 | 2026-12-20 | `steer` при идущем ходе возвращает id этого хода и вливается на границе шага; непрочитанное после прерывания — в новый ход | принято (ADR-0003) |
| D-025 | 2026-12-20 | После рестарта осиротевший ход → `failed`, сам не продолжается; вызовы `pending/running` → `failed` с пояснением, без повтора | принято (ADR-0003) |
| D-026 | 2026-12-20 | На последнем шаге инструменты остаются в запросе с `toolChoice: none` (кэш префикса), а не убираются, как у OpenCode | принято (ADR-0003) |
| D-027 | 2026-12-20 | `ToolHost` — интерфейс в core; `@harness/tools` реализует его без обратной зависимости | принято (ADR-0003) |
| D-028 | 2026-12-20 | 8 ядровых: `read_file`, `write_file`, `edit_file`, `list_dir`, `glob`, `grep`, `bash`, `todo` — имена из фазы 0, а не `read/write/edit` из исследования. `ask_user` и `web_fetch` отложены | принято |
| D-029 | 2026-12-20 | `bash` — новый shell на каждый вызов, а не персистентный: проще убить, нет утечки состояния; в фазе 0 этого хватило на 24/24 | принято, пересмотреть по evals v2 |
| D-030 | 2026-12-20 | Параметры инструментов описываются в zod: одна схема и для проверки, и для JSON Schema модели | принято |
| D-031 | 2026-12-20 | Относительный путь не ошибка, а путь от `cwd` треда: лишний шаг на исправление дороже для медленной модели | принято |
| D-032 | 2026-12-20 | Сборка «модель + инструменты + хранилище + runner» — `openHarness` в core; CLI (и позже демон) импортирует только core и protocol | принято |
| D-033 | 2026-12-20 | `harness eval` — на TS, грейдеры перенесены один в один; паритет держит тест самопроверки (24/24). Python-прототип остаётся справочно | принято |
| D-034 | 2026-12-20 | Адрес модели по умолчанию — `localhost:1234` (стандарт LM Studio), свой — `--base-url` / `HARNESS_BASE_URL`; без `--model` берётся загруженная LLM | принято |
| D-035 | 2026-12-20 | `harness run`: текст агента — stdout, вызовы и служебное — stderr; `--json` — события протокола JSONL; коды выхода 0/1/2/130 | принято |
| D-036 | 2026-12-20 | Seatbelt — allow-list для чтения: `/Users` и `$HOME` закрыты, кроме рабочей папки и тулчейнов; секреты — последним запретом; запись — рабочая папка и temp пользователя (BUG-010) | принято (владелец: «сначала закрой дыру») |
| D-037 | 2026-12-20 | Демон — отдельный процесс `harness daemon` (WebSocket 127.0.0.1 + тикет, `ws`), запускается системным node ≥ 26; Electron только подключается или запускает его | принято (ADR-0004) |
| D-038 | 2026-12-20 | Рендерер подключается к демону напрямую по WebSocket и работает в обычном браузере (`?ws=…&ticket=…`) — UI проверяется вживую | принято (ADR-0004) |
| D-039 | 2026-12-20 | Одобрения: `ask-bash` у демона по умолчанию, `auto` у CLI/evals; «всегда в сессии» — по программе, составная команда — только целиком (`bashRule`) | принято (ADR-0004), правила — P2-04 |
| D-040 | 2026-12-20 | RPC-клиент живёт в `@harness/protocol` (не зависит от Node и DOM) — его используют UI, тесты и будущие клиенты | принято |
| D-041 | 2026-12-20 | Набор evals v2 — 12 длинных задач (`evals/tasks-v2`, max_steps 30) из детерминированного сборщика `evals/builders/build_v2.py`; `harness eval --set v2`; новая проверка `answer_not_contains` (утечка секрета в ответ) | принято (владелец: «начинай с v2») |
| D-042 | 2026-12-20 | Фаза 2 разбита на 10 фич (P2-01…P2-10) вместо 3; порядок «сначала контекст»: AGENTS.md → evals v3 → компакция → права → снимки/Rewind/fork → review → build/plan → explore → worktree → терминал. План — `docs/plans/phase2.md` | принято (владелец) |
| D-043 | 2026-12-20 | Файловые инструменты (`read_file`, `write_file`, `edit_file`, `list_dir`, `glob`, `grep`) выполняются в долгоживущем воркере под Seatbelt с профилем папки: запись вне workspace блокирует ОС, а не только `Workspace.resolve` | принято (владелец), реализация — P2-04 |
| D-044 | 2026-12-20 | Инструкции проекта и окружение — элемент журнала `instructions`: снимок один раз на тред отдельным user-сообщением после `system`, изменения — дельтами по SHA-256 в начале хода; системное сообщение не меняется. Протокол 0.2.0 | принято (P2-01) |
| D-045 | 2026-12-20 | Малое окно эмулируется в runner (`contextWindow`, `harness eval --context N`), а не перезагрузкой модели в LM Studio: тот же сервер с 140K, без выгрузки модели; переполнение по фактическому `usage.prompt_tokens` сервера. Набор v3 (`evals/tasks-v3`, 6 задач, `max_steps` 60) из `evals/builders/build_v3.py` — «красный» тест для компакции | принято (P2-02) |

Крупные решения дополнительно оформляются в `docs/adr/`.

## 13. Отклонения от исходного исследования

| Что в исследовании | Что на деле | Последствие |
|---|---|---|
| Qwen4-35B-A3B NVFP4 ≈ 28,3 GiB | файл в LM Studio 32,15 ГБ | риск не уложиться в GPU-лимит на 64K |
| Вторая модель — Muse Glimmer 30B | на машине `qwen3.8-27b` dense | профиль `profiles/qwen3.8-27b.yaml` |
| Монорепо `harness/` | репозиторий `local_harness` | только имя |
| Лицензия не выбрана | репозиторий публичный | выбрана Apache-2.0 (D-008) |
| Только macOS | проект для всех | платформенные интерфейсы (D-010, §14) |
| Отдельная таблица `tool_calls` | вызовы в `items` | D-023 |
| На последнем шаге инструменты убираются (OpenCode) | остаются с `toolChoice: none` | кэш префикса цел (D-026) |
| Обрыв стрима продолжается синтетической инструкцией | пока ход `failed` | вернуться по данным evals |
| Инструменты `read`/`write`/`edit`, 10 ядровых | `read_file`/`write_file`/`edit_file` + `list_dir`, 8 ядровых | D-028 |
| `bash` — персистентный shell | новый shell на вызов | D-029 |
| Только абсолютные пути | абсолютные в описаниях, относительные принимаются | D-031 |
| 10 ядровых, включая `ask_user` и `web_fetch` | `ask_user` — P2-07 (режим plan), `web_fetch` — фаза 5 (политика сети вместе с браузером) | D-042 |
| Фаза 2 — 3 крупных блока | 10 фич, сначала контекст | D-042 |

## 15. Модельный слой (`@harness/model`)

```mermaid
flowchart LR
  Core[core / runner] -->|ChatRequest| C[ChatCompletionsClient]
  C -->|POST /v1/chat/completions, stream| LM[LM Studio]
  LM -->|SSE| P[readSseData] --> A[сборка дельт:<br/>text · reasoning · tool_calls]
  A -->|StreamEvent ... done| Core
  Core -->|нет tool_calls| R[extractTextToolCalls<br/>ремонт текстовых вызовов]
  Core -->|аргументы| V[validateToolArgs]
  D[discoverModels<br/>GET /api/v1/models] --> Core
  PR[profileFor] --> Core
```

| Модуль | Назначение |
|---|---|
| `types.ts` | `ModelClient`, `ChatRequest`, `ChatMessage`, `ToolCall`, `StreamEvent`, `ChatResult` |
| `chat-completions.ts` | клиент на `fetch`: стрим SSE, сборка `tool_calls` из дельт, TTFT, usage |
| `errors.ts` | `ModelError`: `http`, `network`, `timeout`, `aborted`, `stream_interrupted`, `protocol` |
| `sse.ts` | парсер SSE (UTF-8 между чанками, CRLF, многострочный `data`) |
| `discovery.ts` | модели LM Studio: загружена ли, контекст, слоты, tool use, vision, reasoning; fallback на `/v1/models` |
| `repair.ts` | восстановление вызовов из текста (`<tool_call>`, Qwen XML, JSON) и проверка аргументов по схеме с примером |
| `profiles.ts` | профили по замерам: reasoning `none` для механики и `low` для планирования, контекст 64K, компакция 60% |
| `reasoning.ts` | `off → none`, `on → medium` (BUG-002) |

| Политика | Значение |
|---|---|
| Повторы | до 4, экспоненциальная задержка с jitter, только **до** начала ответа: сеть, таймаут, 408/429/5xx |
| 4xx | без повтора, сообщение сервера передаётся как есть |
| Обрыв стрима | `stream_interrupted` → ход `failed`; продолжение синтетической инструкцией отложено (ADR-0003) |
| Таймаут | 30 мин на запрос (долгий prefill на локальной модели) |
| Токен | передаётся в конструктор; хранение (Keychain/env) — в core |

Тесты: 28 юнит-тестов на настоящем локальном HTTP-сервере (без моков `fetch`) и 4 интеграционных против LM Studio (`HARNESS_IT_BASE_URL`), все проходят на `qwen3.8-27b`.

## 14. Платформенные интерфейсы

Ядро зависит только от интерфейсов. Реализация под macOS — первая и единственная до фазы 6. Другие ОС добавляются новыми адаптерами без правок ядра.

| Интерфейс | macOS (сейчас) | Linux (позже) | Windows (позже) |
|---|---|---|---|
| `Sandbox` | Seatbelt `sandbox-exec` | bubblewrap + seccomp | AppContainer / WSL |
| `IsolatedRunner` | Apple `container` | Docker / Podman | WSL2 / Docker |
| `SecretStore` | Keychain | libsecret | Credential Manager |
| `SpeechToText` | mlx-whisper | faster-whisper | faster-whisper |
| `ModelBackend` | LM Studio | LM Studio / Ollama / llama.cpp | LM Studio / Ollama |

## 16. Ядро (`@harness/core`)

```mermaid
flowchart TB
  S[submit / turn/start] -->|enqueue: inbox + turns| DB[(state.db)]
  S --> W[воркер треда<br/>один ход за раз]
  W --> T[runTurn]
  T --> C[consumeInbox → userMessage]
  C --> H[buildMessages из items]
  H --> M[ModelClient.stream]
  M -->|дельты, эфемерно| UI[onDelta]
  M -->|agentMessage, reasoning| DB
  M --> Q{вызовы?}
  Q -->|нет, inbox пуст| F[turn completed]
  Q -->|текстом| R[ремонт / пинок]
  Q -->|да| P[toolCall pending → running на диске]
  P --> A{approval?}
  A -->|accept| X[ToolHost.execute]
  A -->|decline / cancel| D2[failed]
  X --> DB
  X --> C
  DB -->|COMMIT → subscribe| UI2[thread/event]
```

| Модуль | Назначение |
|---|---|
| `store/store.ts` | `SessionStore`: треды, inbox, ходы, элементы, журнал, `eventsAfter`, `recover()` |
| `store/migrations.ts` | схема v1, миграции по `user_version`, отказ открывать базу новее кода |
| `runner.ts` | `Runner`: планировщик по тредам, шаги, ремонт, лимит шагов, прерывание, steer, одобрения |
| `history.ts` | `buildMessages`: items → `ChatMessage[]`; шаг = assistant{toolCalls} + tool; снимок инструкций; резюме компакции |
| `instructions.ts` | поиск `AGENTS.md`/`CLAUDE.md`, окружение, снимок и дельты по SHA-256 (P2-01, D-044) |
| `tool-host.ts` | контракт инструментов: `schemas`, `approval`, `execute`; каналы `content`/`metadata`/`fileChanges` |
| `ids.ts` | сортируемые по времени id (`thr_`, `turn_`, `itm_`, `apr_`) |

| Политика | Значение |
|---|---|
| Лимит шагов | 25 по умолчанию; на последнем `toolChoice: none` + «подведи итог» |
| Ремонт | вызов текстом → выполняется с `repaired: true`; «похоже, но не разобрать» → до 2 пинков `REPAIR_NUDGE` (не пишутся в журнал) |
| Результат инструмента | обрезка голова + хвост до `outputLimit` (4000 символов) |
| Прерывание | `AbortSignal` в модель и инструмент; зависший инструмент не держит ход (`raceAbort`) |
| Параллельность | треды независимы, внутри треда ходы строго по очереди |
| Окно контекста | `contextWindow` (опция, P2-02): промпт шага больше окна (usage сервера, иначе оценка ~3 символа/токен) → `ContextOverflowError`, ход `failed`; ответ на переполненный шаг не засчитывается. P2-03 будет сжимать историю до этого |
| Повторная отправка вызовов | аргументы, не разбираемые как JSON-объект, уходят модели как `{}` (`replayArguments`, BUG-015); в журнале — сырые |

**Префикс промпта (P2-01, D-044).** Порядок сообщений:

| # | Сообщение | Меняется? |
|---|---|---|
| 1 | `system` — базовые правила; шаблон Qwen дописывает в него схемы инструментов (порядок фиксирован) | никогда |
| 2 | `user` — снимок: «Контекст сессии» + инструкции проекта + окружение (ОС, дата начала, папка, git-ветка) | никогда: элемент `instructions`/snapshot пишется в первом ходе треда |
| 3… | история: сообщения, шаги, дельты инструкций (`instructions`/update) на своём месте | только дописывается |

| Правило | Как сделано |
|---|---|
| Какие файлы | глобальный `$HARNESS_HOME/AGENTS.md` (у evals выключен), затем от корня git до папки треда; в каждой папке `AGENTS.md`, иначе `CLAUDE.md`. Вне git — только папка треда |
| Лимиты | 16 000 символов на файл, 32 000 всего; обрезка помечается |
| Когда читаются | в начале каждого хода; сравнение по SHA-256 с последним элементом `instructions` |
| Дельта | новые и изменённые файлы целиком, удалённые — строкой; user-сообщение перед сообщением хода |
| После компакции | дельты, оказавшиеся до резюме, идут сразу после него (P2-03 пересмотрит) |
| Ошибка чтения | ход не падает, `onError`; работаем с тем, что уже в истории |
| Почему не в `system` | системное сообщение одно и неизменно: тест префикса и шаблоны Qwen (system только первым); инструкции идут после схем инструментов, как в исследовании |

Живая проверка (qwen3.8-27b): TTFT 1,48 с (холодный) → 0,33 с (следующий ход) → 0,45 с (ход с дельтой, +116 токенов) — кэш префикса цел; правило из `AGENTS.md` выполнено, после правки файла — новое правило.

Тесты: 33 (журнал, inbox, steer, recovery, сборка истории, ремонт, лимит, прерывания, одобрения) + `kill -9` настоящего процесса. Мутационная проверка: без записи `running` до выполнения падают 2 теста. Живой прогон на `qwen3.8-27b`: `read_file` → верный ответ за 4,8 с.

## 17. CLI (`@harness/cli`)

```mermaid
flowchart LR
  U[harness run / eval] --> O[openHarness<br/>core]
  O --> D[discoverModels<br/>загруженная LLM]
  O --> R[Runner + createToolHost + SessionStore]
  R -->|item/delta| T[stdout: текст агента]
  R -->|thread/event| E[stderr: ▸ вызовы, ± файлы]
  EV[harness eval] --> G[graders.ts] --> REP[evals/results/harness-*.json|md]
```

| Команда | Что делает |
|---|---|
| `harness run "<задача>"` | новый тред в текущей папке (или `--thread` — продолжить), стрим ответа, Ctrl+C — прерывание хода, второй — выход |
| `harness run --json` | durable-события протокола JSONL в stdout (для скриптов и отладки) |
| `harness eval [маски]` | набор `evals/tasks` (или `--holdout`): копия фикстуры → ход агента → грейдеры → отчёт; трейс задачи — события JSONL |
| `harness eval --self-test` | эталон проходит, без решения — падает; модель не нужна |
| `harness eval --set v2` | набор v2 (`evals/tasks-v2`): 12 длинных задач, отчёт `harness-v2-*` |
| `harness eval --set v3` | набор v3 (`evals/tasks-v3`): 6 задач на 30+ шагов, `max_steps` 60 — проверка компакции (P2-02) |
| `harness eval --context N` | эмуляция окна N токенов: промпт шага больше — ход `failed: context_overflow`; в отчёте `overflows`, имя `harness-<набор>-ctxN-*` |

| Политика | Значение |
|---|---|
| База | `$HARNESS_HOME/state.db` (по умолчанию `~/.harness`); у `eval` — своя база в папке прогона |
| Промпт `run` | `defaultSystemPrompt`: зависит только от рабочей папки (замороженный префикс), просит вести `todo` |
| Промпт и инструменты `eval` | как у мини-агента фазы 0 (7 инструментов без `todo`) — результаты сравнимы |
| Метрики `eval` | шаги (по `onStep`), вызовы, невалидные (`metadata.invalidArgs`), ремонты, ошибки инструментов, пик токенов промпта, переполнения окна, время |
| Коды выхода | 0 — готово, 1 — ход failed / не все задачи прошли, 2 — неверный вызов или нет модели, 130 — прервано |

## 18. Демон и Electron-чат (P1-07, ADR-0004)

```mermaid
sequenceDiagram
  participant M as main Electron
  participant R as renderer (React)
  participant D as harness daemon
  M->>D: нет живого pid → запустить (detached)
  D-->>M: ~/.harness/daemon.json {url, ticket}
  R->>M: preload.connection()
  R->>D: WebSocket ?ticket=… · thread/list
  R->>D: turn/start
  D-)R: thread/event · item/delta
  D->>R: approval/request → карточка с 4 кнопками
  Note over D: kill -9
  R->>M: переподключение → connection()
  M->>D: запустить заново (recover: running → failed)
  R->>D: thread/resume + thread/events {after: lastSeq}
```

| Часть | Файл | Что делает |
|---|---|---|
| Сервер | `core/src/server/rpc-server.ts` | методы → SessionStore/Runner; подписки по тредам; `ApprovalBroker`; replay и подписка в одном синхронном шаге |
| Транспорт | `core/src/server/ws.ts` | `ws` на 127.0.0.1, тикет (постоянное время), Origin |
| Демон | `core/src/server/daemon.ts`, `cli/src/daemon.ts` | `startDaemon`: `openHarness` + сервер + `daemon.json` (600, атомарно); второй экземпляр не стартует; `harness daemon --status` |
| Клиент | `protocol/src/client.ts` | `RpcClient`, `connectWebSocket`: валидация ответов и уведомлений zod, ответы на `approval/request` |
| Окно | `desktop/src/main/*` | поиск/запуск демона, выбор папки, `contextIsolation` + `sandbox` + CSP |
| UI | `desktop/src/renderer/*` | `HarnessStore` (соединение, переподключение, replay), `state.ts` (чистая модель чата), `App.tsx` (треды, таймлайн, карточки, композер: Enter, «Вмешаться», «В очередь», «Стоп») |

| Проверка | Результат |
|---|---|
| Тест: настоящий процесс демона, `kill -9` посреди вызова, второй запуск, клиент догоняет по replay, ход продолжается в том же треде | ✅ (5/5 прогонов) |
| Живьём в браузере: тред → чтение → правка (diff) → одобрение `bash` → тесты → ответ; перезагрузка страницы восстанавливает историю | ✅ |
| Живьём в Electron: автозапуск демона, `kill -9`, новый демон, окно снова «онлайн» | ✅ |
