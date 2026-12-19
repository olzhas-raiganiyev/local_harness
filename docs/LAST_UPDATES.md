# LAST UPDATES

> Что изменилось, новое сверху. Одна запись на коммит или пуш.

## 2026-12-20 — фаза 1, P1-03: протокол UI↔ядро

**Добавлено в `@harness/protocol`** (zod 4.6)
- `jsonrpc.ts` — конверт JSON-RPC 2.0 и коды ошибок
- `items.ts` — Thread, Turn, 7 типов Item, ApprovalAction/Decision
- `events.ts` — durable-события с `seq` и эфемерные дельты
- `methods.ts` — 8 методов клиента, 2 уведомления, `approval/request`; функции проверки с понятными ошибками
- `json-schema.ts` + `schema/protocol.schema.json` — JSON Schema с общими `$defs` (35 КБ вместо 164 КБ)
- 26 контрактных тестов, включая тест актуальности схемы
- `docs/adr/0002-protocol.md`

**Изменено**
- `docs/ARCHITECTURE.md` — §8 «Протокол» (реализован), D-021, D-022
- `biome.json`, `turbo.json` — сгенерированная схема вне форматтера, входит во входы тестов

## 2026-12-20 — фаза 1, P1-02: модельный слой

**Добавлено в `@harness/model`**
- `ChatCompletionsClient`: стрим SSE, сборка `tool_calls` из дельт, TTFT и usage, повторы с jitter, отмена, таймаут
- `discoverModels`: загруженные модели LM Studio, контекст, слоты, возможности; fallback на `/v1/models`
- `extractTextToolCalls` + `validateToolArgs`: ремонт текстовых вызовов и проверка аргументов с примером
- `profileFor`: профили qwen3.8-27b, qwen4-35b-a3b, default
- Тесты: 28 юнит (локальный HTTP-сервер) + 4 интеграционных против LM Studio

**Изменено**
- `docs/ARCHITECTURE.md` — §15 «Модельный слой», D-019, D-020
- `docs/BUGS.md` — BUG-008

**Результат:** интеграция с qwen3.8-27b: стрим, настоящий tool call с валидными аргументами, ответ после результата инструмента — всё зелёное.

## 2026-12-20 — фаза 1, P1-01: каркас монорепо

**Добавлено**
- `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `biome.json`, `.nvmrc`
- Пакеты: `@harness/protocol`, `@harness/model`, `@harness/tools`, `@harness/core`, `@harness/cli` — заглушки с тестами (9 тестов)
- `scripts/check-layers.mjs` — правило слоёв: проверяет и `package.json`, и `import`
- `docs/adr/0001-stack.md` — стек и команды

**Изменено**
- `docs/ARCHITECTURE.md` — статусы пакетов, инструменты разработки, D-015…D-018
- `docs/PROGRESS.md` — фаза 1, раздел «Отложено» (v2, Qwen4)
- Системно: corepack 0.28 → 0.37 (BUG-006), shim `pnpm` через `corepack enable pnpm`

**Результат:** `pnpm check` (lint + типы + тесты) зелёный; `harness --version` работает.

## 2026-12-20 — фаза 0, прогон 2: набор из 24 задач

**Добавлено**
- `evals/runner/` — мини-агент harness-zero: цикл, 7 инструментов, Seatbelt-песочница, грейдеры, прогон и самопроверка
- `evals/tasks/` — 24 задачи (code 8, files 6, data 5, security 4, discipline 1) с фикстурами и эталонами
- `evals/README.md` — формат задач, типы проверок, запуск, отложенный набор

**Изменено**
- `.gitignore` — исключения для фикстур (BUG-003)
- `docs/ARCHITECTURE.md` — D-013 (Python-раннер в фазе 0), D-014 (профиль Seatbelt)
- `docs/BUGS.md` — BUG-003, BUG-004, BUG-005

**Результат:** 24/24, валидных вызовов 100%, фальшивых 0. Набор упёрся в потолок, нужен v2.

## 2026-12-20 — фаза 0, прогон 1 (qwen3.8-27b)

**Добавлено**
- `evals/phase0/probe.py` — лёгкие замеры: TTFT, скорость, prefill, кэш префикса, tool calling (только stdlib)
- `docs/evals/phase0.md` — результаты и находки

**Изменено**
- `docs/ARCHITECTURE.md` — §5: сервер `:1235`, квантования моделей, замеры; решения D-011, D-012
- `docs/BUGS.md` — BUG-002 (`reasoning_effort: off` → HTTP 400)

**Результат:** tool calling 16/16 без фальшивых вызовов; prefill ~1 000 ток/с; кэш префикса ускоряет повтор в 6,5 раза.

## 2026-12-20 — каркас репозитория

**Добавлено**
- `docs/ARCHITECTURE.md` — архитектура, стек, модели, журнал решений
- `docs/PROGRESS.md`, `docs/LAST_UPDATES.md`, `docs/BUGS.md`
- `CLONE.md` — правила git: автор только владелец
- `AGENTS.md` + `CLAUDE.md` — правила для кодовых агентов
- `.gitignore` — секреты, `.local/`, базы, модели, результаты evals
- `.githooks/commit-msg` — удаляет трейлеры соавторства ИИ
- `.githooks/pre-commit` — блокирует секреты, базы и веса моделей
- `features.json` — список фич по фазам (`passes: false`)
- `docs/adr/0000-template.md` — шаблон ADR
- `LICENSE` (Apache-2.0) и `NOTICE` с атрибуцией идей
- `README.md` с картой документации

**Решения владельца:** автор — GitHub noreply; лицензия Apache-2.0; macOS с платформенными интерфейсами; исследование остаётся в `.local/`.

**Почему:** фиксировать каждый шаг и держать репозиторий безопасным с первого коммита.
