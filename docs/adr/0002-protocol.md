# ADR-0002 — протокол UI↔ядро

| Поле | Значение |
|---|---|
| Дата | 2026-12-20 |
| Статус | принято |
| Пакет | `@harness/protocol` (версия протокола 0.1.0) |

## Контекст
UI (Electron), CLI и будущие клиенты (iPhone, evals) говорят с ядром `harnessd`. Нужны: стриминг, одобрения от сервера, переподключение без потери событий, один источник истины для схем.

## Варианты

| Вариант | Плюсы | Минусы |
|---|---|---|
| **JSON-RPC 2.0 по WebSocket** (Codex) | двунаправленный: сервер сам шлёт запросы одобрения; простой | свой протокол |
| HTTP + SSE (OpenCode) | стандартные инструменты, OpenAPI | одобрения — отдельными HTTP-вызовами |
| UI поверх MCP | готовый стандарт | OpenAI пробовала и отказалась: «оказалось трудно» |

## Решение
JSON-RPC 2.0 по WebSocket на `127.0.0.1` с одноразовым тикетом, stdio для тестов. Примитивы Codex (Thread → Turn → Item), надёжность OpenCode (durable-лог, replay по `seq`). Схемы — zod 4, из них выводятся TS-типы и JSON Schema.

```mermaid
sequenceDiagram
  participant UI
  participant Core as harnessd
  UI->>Core: thread/start {cwd}
  Core-->>UI: {thread}
  UI->>Core: turn/start {threadId, text, mode: queue}
  Core-->>UI: {turnId}  (сразу, после записи в inbox)
  Core-)UI: thread/event turn/started (seq 2)
  Core-)UI: item/delta (текст, без seq)
  Core->>UI: approval/request {action}
  Note over Core: ход на паузе
  UI-->>Core: {decision: acceptForSession}
  Core-)UI: thread/event item/completed (seq 5)
  Note over UI: обрыв связи
  UI->>Core: thread/events {after: 5}
  Core-->>UI: {events: [...], syncSeq: 9}
  Core-)UI: живые события с seq > 9
```

## Состав

| Группа | Методы / типы |
|---|---|
| Клиент → сервер | `thread/start · resume · fork · archive · list · events`, `turn/start · interrupt` |
| Сервер → клиент, уведомления | `thread/event` (durable, с `seq`), `item/delta` (эфемерное, без `seq`) |
| Сервер → клиент, запросы | `approval/request` → `accept · acceptForSession · decline · cancel` |
| Item | `userMessage`, `agentMessage`, `reasoning`, `toolCall`, `fileChange`, `approvalRequest`, `compaction` |
| Durable-события | `thread/started · archived`, `turn/queued · started · completed`, `item/started · completed`, `approval/resolved` |
| Ошибки | стандартные JSON-RPC + `ThreadNotFound -32001`, `TurnNotFound -32002`, `TurnBusy -32003`, `Unauthorized -32004`, `ModelUnavailable -32005` |

## Отличия от Codex и OpenCode

| Что | У них | У нас | Почему |
|---|---|---|---|
| Одобрения | `item/commandExecution/requestApproval` и др. на каждый тип | один `approval/request` с `action.kind` | одна карточка в UI, один обработчик |
| Дельты в replay | OpenCode: не попадают | не попадают | итог всё равно приходит в `item/completed` |
| `toolCall` | — | каналы `content` (модели) и `metadata` (UI) + флаг `repaired` | видно, какие вызовы восстановил ремонт |

## Последствия
- `packages/protocol/schema/protocol.schema.json` (≈35 КБ, общие сущности в `$defs`) коммитится. Тест падает, если файл устарел: `pnpm --filter @harness/protocol schema`.
- Несовместимые изменения схем → новая `PROTOCOL_VERSION`.
- Пути (`cwd`, вложения, `fileChange.path`) только абсолютные: это проверяет схема.
