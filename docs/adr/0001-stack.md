# ADR-0001 — базовый стек монорепо

| Поле | Значение |
|---|---|
| Дата | 2026-12-20 |
| Статус | принято |

## Контекст
Фаза 1: ядро `harnessd`, протокол, модельный слой, инструменты, CLI, позже Electron-UI. Один разработчик плюс кодовые агенты. Машина: macOS 26.5, Node 26.13.

## Варианты и выбор

| Вопрос | Варианты | Выбрано | Почему |
|---|---|---|---|
| Язык ядра | TypeScript / Python | **TypeScript** | один язык с UI, общие zod-схемы, официальный MCP TS SDK (исследование) |
| Рантайм | Node 26 / Bun | **Node ≥ 26** | встроенный `node:sqlite`, стабильный, Electron на Node |
| Пакетный менеджер | pnpm / npm / Bun | **pnpm 12** (через corepack, версия закреплена в `packageManager`) | быстрые workspaces, строгие зависимости |
| Оркестрация задач | pnpm -r / **Turborepo** | **Turborepo 2.11** | кэш задач, порядок по графу зависимостей (выбор владельца) |
| Сборка TS | Node исполняет .ts / **tsc → dist** | **tsc → dist** (TypeScript 7.1) | классические артефакты, полные возможности TS (выбор владельца) |
| SQLite | better-sqlite3 / **node:sqlite** | **node:sqlite** (SQLite 3.54, FTS5) | без нативной сборки и пересборки под Electron (выбор владельца) |
| Тесты | **Vitest 5** / node:test | **Vitest** | быстрый, совместим с будущим UI на Vite |
| Линт и формат | **Biome 2.6** / ESLint + Prettier | **Biome** | один инструмент, быстрый; Markdown исключён из форматирования |

## Структура

```
apps/cli            @harness/cli       → protocol, core
packages/protocol   @harness/protocol  → (ничего)
packages/model      @harness/model     → protocol
packages/tools      @harness/tools     → protocol
packages/core       @harness/core      → protocol, model, tools
```

Правило слоёв проверяет `scripts/check-layers.mjs` (запускается в `pnpm lint`): и зависимости в `package.json`, и реальные `import`. UI (`@harness/desktop`) сможет импортировать только `protocol` и `ui-kit`.

## Команды

| Команда | Что делает |
|---|---|
| `pnpm install` | установка зависимостей |
| `pnpm build` | сборка всех пакетов (turbo, по графу) |
| `pnpm test` | тесты Vitest |
| `pnpm typecheck` | проверка типов |
| `pnpm lint` | Biome + правило слоёв |
| `pnpm check` | lint + typecheck + test — перед каждым коммитом |

## Последствия
- Пакеты экспортируют `dist/`, поэтому тесты и проверка типов зависят от сборки зависимостей (`dependsOn: ^build` в turbo).
- `node:sqlite` требует Node ≥ 26 у харнесса. Ядро работает отдельным процессом, а не внутри Electron.
- Turborepo и TypeScript 7 — внешние бинарники. Версии закреплены точно.
