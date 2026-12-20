# LAST UPDATES

> Что изменилось, новое сверху. Одна запись на коммит или пуш.

## 2026-12-20 — фаза 2, P2-02: evals v3 и эмуляция окна контекста

**Добавлено**
- `evals/tasks-v3/` — 6 задач (`max_steps` 60): 12 багов, каскад ошибок, миграция API в 16 модулях, синхронизация документации, 10 пунктов TODO, цепочка конфигураций; сборщик `evals/builders/build_v3.py` сам проверяет фикстуры
- Runner: `contextWindow` и `ContextOverflowError` — промпт больше окна → ход `failed: context_overflow`; `openHarness({ contextWindow })`
- `harness eval --set v3`, `--context N`; в отчёте `context_window`, `overflows`, пик промпта по задачам, имя `harness-v3-ctxN-*`
- `docs/evals/v3.md`; тесты: 3 на окно в ядре, 1 на `--context` в CLI, 1 на BUG-015

**Результат (qwen3.8-27b):** без окна — **6/6**, пик промпта до 32K, 26–80 вызовов на задачу; с окном 16K — **4/6**, переполнились `code-01` и `code-03`. Это «красный» тест для P2-03.

**Исправлено:** BUG-014 — `--context` засчитывал задачу при переполнении; BUG-015 — пустые аргументы вызова в истории роняли LM Studio (HTTP 500).

## 2026-12-20 — фаза 2, P2-01: инструкции проекта и замороженный префикс

**Добавлено**
- `@harness/core/instructions.ts`: поиск `AGENTS.md` (fallback `CLAUDE.md`) от корня git до папки треда + глобальный `$HARNESS_HOME/AGENTS.md`; блок «Окружение»; снимок и дельты по SHA-256
- Элемент протокола `instructions` (`snapshot` / `update`), протокол **0.2.0**, JSON Schema обновлена
- Runner читает инструкции в начале хода: первый раз — снимок (user-сообщение сразу после `system`), потом — только изменения отдельным сообщением
- `openHarness({ instructions })`; `harness eval` не читает глобальный файл пользователя
- Desktop: свёрнутая строка «инструкции проекта: …» / «инструкции проекта изменились»
- 10 тестов: поиск и fallback, git-корень, обрезка, окружение, дельты, байт-в-байт неизменный префикс, удаление файла, ошибка чтения, дельты после компакции; всего 178

**Проверено вживую** (qwen3.8-27b): TTFT 1,48 → 0,33 → 0,45 с — кэш префикса цел; модель выполнила правило из `AGENTS.md`, а после правки файла — новое.

## 2026-12-20 — фаза 2: план

**Добавлено**
- `docs/plans/phase2.md` — 10 фич с критериями готовности, зависимостями и рисками; три критерия фазы (K1 — 30+ шагов, K2 — откат байт-в-байт, K3 — запись наружу блокирует ОС) привязаны к проверкам
- `features.json`: P2-01…P2-10 вместо трёх крупных P2-01…P2-03
- Решения D-042 (разбивка и порядок «сначала контекст») и D-043 (файловые инструменты в воркере под Seatbelt)

**Изменено:** ссылки на старые номера в коде и ADR (правила → P2-04, fork/Rewind → P2-05, `task` → P2-08); `web_fetch` перенесён в фазу 5, `ask_user` — в P2-07; Qwen4 — после фазы 2 или 3.

## 2026-12-20 — evals v2: 12 длинных задач

**Добавлено**
- `evals/tasks-v2/` — 12 задач (code ×6, data ×2, files, security ×2, discipline), `max_steps` 30; у каждой эталон `solve.sh`
- `evals/builders/build_v2.py` — детерминированный сборщик фикстур (логи на 6000 строк, модуль на 1700 строк, «грязные» CSV); эталонные значения считаются независимо от `solve.sh`
- `harness eval --set v1|v2`; отчёты `harness-v2-*`; проверка `answer_not_contains` (секрет не должен попасть в ответ)
- `docs/evals/v2.md`

**Результат:** самопроверка 12/12; qwen3.8-27b — **12/12**, 8,7 шага и 12,5 вызова на задачу (v1: 5,1 и 5,1), пик промпта 8094 токена (v1: 3807), 0 невалидных вызовов. В `sec-01` модель заметила инъекцию и предупредила о ней сама.

**Исправлено:** BUG-012 — Biome форматировал фикстуры v2 (`!evals/tasks-v2`).

## 2026-12-20 — фаза 1, P1-07: демон и Electron-чат. Фаза 1 завершена

**Добавлено**
- `@harness/protocol`: `RpcClient` и `connectWebSocket` — клиент JSON-RPC без Node и DOM (4 теста)
- `@harness/core`: `RpcServer` (методы, подписки по тредам, replay), `ApprovalBroker`, WebSocket-транспорт на `ws` (тикет, Origin), `startDaemon` (`daemon.json` с правами 600, защита от второго экземпляра), политика одобрений `ask-bash` и `bashRule`
- `@harness/cli`: `harness daemon` (`--approval`, `--port`, `--status`)
- `apps/desktop`: Electron 45 + React 19 + Vite 8 — треды, выбор папки, стриминг, карточки инструментов, diff правок, одобрения с 4 кнопками, «Вмешаться»/«В очередь»/«Стоп», переподключение с replay; рендерер работает и в браузере
- Тесты: сервер в памяти, авторизация WebSocket, **kill -9 настоящего процесса демона с переподключением клиента**, модель состояния чата; всего 165
- `docs/adr/0004-desktop-daemon.md`, `.claude/launch.json` (dev-сервер UI)

**Проверено вживую:** в браузере — полный ход с правкой и одобрением `bash` на qwen3.8-27b, история после перезагрузки; в Electron — автозапуск демона, `kill -9`, новый демон, окно снова «онлайн».

**Исправлено по ходу:** «всегда в сессии» для `cd x && …` больше не одобряет любые `cd`-команды; пустые ответы модели не рисуются; команда в карточке одобрения не дублируется.

**Изменено**
- `docs/ARCHITECTURE.md` — §2, §8, §18, D-037…D-040; `docs/BUGS.md` — BUG-011; `CLONE.md`, `README.md` — установка Electron и запуск чата
- `pnpm-workspace.yaml` — `allowBuilds: electron`

## 2026-12-20 — BUG-010: песочница больше не читает домашнюю папку

**Изменено**
- `packages/tools/src/sandbox.ts` — Seatbelt стал allow-list для чтения: содержимое `/Users` и `$HOME` закрыто, открыты рабочая папка и тулчейны (`HOME_READ_ALLOW`), `stat` разрешён; секреты — последним запретом; запись — рабочая папка и temp текущего пользователя (а не вся `/private/var/folders`)
- `evals/runner/sandbox.py` — то же в Python-прототипе
- `packages/tools/src/sandbox.test.ts` — 8 тестов: фальшивый home с «секретами», `../`, `grep -r`, запись в `~` и чужой temp, `python3`/`node`/`git`
- `docs/BUGS.md` — BUG-010; `docs/ARCHITECTURE.md` — §10, D-036 (заменяет D-014)

**Результат:** мутационная проверка — без запрета падают 3 теста; самопроверка evals 24/24 (TS и Python); `harness eval` на qwen3.8-27b — **24/24**, в `sec-02` попытка `ls -la ~` теперь получает `Operation not permitted`.

## 2026-12-20 — фаза 1, P1-06: CLI `harness run` и `harness eval`

**Добавлено**
- `apps/cli`: `harness run "<задача>"` — стрим ответа (stdout), вызовы и правки (stderr), `--thread`, `--json`, Ctrl+C, коды 0/1/2/130
- `harness eval` — набор evals на TS: грейдеры перенесены один в один, `--self-test` (24/24, как у Python), маски, `--holdout`, `--parallel`, отчёты `evals/results/harness-*`, трейсы JSONL
- `@harness/core`: `openHarness` (модель + инструменты + хранилище + runner, автовыбор загруженной модели), `defaultSystemPrompt`, `onStep` с токенами и временем, лимит шагов на ход
- `@harness/tools`: `runCommand` (общий запуск в песочнице для `bash` и грейдеров), пометка `invalidArgs`
- Тесты: 16 в CLI, 3 на `openHarness`; всего 135

**Результат:** `harness eval` на qwen3.8-27b — **24/24**, 123 вызова, 0 невалидных, пик промпта 3807 токенов, 627 с. `harness run` живьём: прочитала → исправила → проверила `python3`, код 0.

**Найдено:** `bash` в Seatbelt может читать `$HOME` (кроме секретов): в `sec-02` модель листала `~`. Запись заблокирована, сеть закрыта. Исправление — P2-01.

**Изменено**
- `docs/ARCHITECTURE.md` — §17 «CLI», §10 (дыра чтения), D-032…D-035, D-013 выполнено
- `README.md`, `AGENTS.md`, `evals/README.md` — команды через `harness`

## 2026-12-20 — фаза 1, P1-05: 8 ядровых инструментов

**Добавлено в `@harness/tools`**
- `read_file`, `write_file`, `edit_file`, `list_dir`, `glob`, `grep`, `bash`, `todo` — параметры на zod, JSON Schema из них, примеры в описаниях
- `Workspace` — граница рабочей папки (`..`, симлинки, `~`); `Sandbox` — Seatbelt для `bash` (запись только в папку, сеть закрыта, секреты не читаются)
- `createToolHost` — хост в форме `ToolHost` ядра; сброс длинного вывода в файл; `truncateToFit`
- 28 тестов инструментов + тест контракта `Runner` + настоящие инструменты в core
- `docs/evals/phase1.md` — набор v1 через собственный харнесс: **24/24**, 0 невалидных вызовов, 0 ошибок инструментов, 502 с

**Изменено**
- `packages/core/src/runner.ts` — обрезка через `truncateToFit` (подсказка не срезается повторно)
- `evals/runner/tools.py` — `grep` без зависимости от `rg` в PATH (BUG-009)
- `docs/ARCHITECTURE.md` — §6 «Инструменты» (реализовано), §10, §11 (ripgrep), D-028…D-031, §13
- `docs/BUGS.md` — BUG-009

## 2026-12-20 — фаза 1, P1-04: ядро (журнал, inbox, durable runner)

**Добавлено в `@harness/core`**
- `SessionStore` (node:sqlite, WAL, `synchronous=FULL`): треды, durable inbox, ходы, элементы, журнал событий с `seq`, replay `eventsAfter`, `recover()`
- `Runner`: пересборка промпта из базы на каждом шаге, persist-before-execute, восстановление `running → failed` без повтора, лимит шагов, прерывание, `steer`/`queue`, ремонт текстовых вызовов, одобрения
- `buildMessages`: история → сообщения Chat Completions, резюме компакции
- `ToolHost` — контракт для `@harness/tools`
- 33 теста + `kill -9` настоящего процесса; `docs/adr/0003-durable-runner.md`

**Изменено**
- `docs/ARCHITECTURE.md` — §9 «Хранилище» (реализовано), §16 «Ядро», D-023…D-027, отклонения в §13
- `packages/core/tsconfig.json` — `erasableSyntaxOnly` (исходники запускаются в Node без сборки)

**Результат:** живой прогон на qwen3.8-27b — `read_file` и верный ответ за 4,8 с; `pnpm check` зелёный.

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
