# CLONE — правила работы с репозиторием

> Обязательны для людей и для ИИ-агентов (Claude Code, Codex и любых других).

## 1. Авторство — главное правило

| Правило | Как обеспечено |
|---|---|
| Автор и коммиттер каждого коммита — только владелец репозитория | `git config user.name / user.email` в репозитории |
| **Никаких** `Co-Authored-By: Claude …` и других ИИ-соавторов | хук `.githooks/commit-msg` вырезает такие трейлеры |
| Никаких строк «Generated with Claude Code» в коммитах и PR | тот же хук; агентам запрещено писать их в PR |

## 2. Настройка после клонирования

```bash
git clone https://github.com/olzhas-raiganiyev/local_harness.git
```

```bash
cd local_harness && git config core.hooksPath .githooks
```

Проверка, что хуки подключены:

```bash
git config core.hooksPath
```

Зависимости и сборка (Node ≥ 26, corepack ≥ 0.31):

```bash
corepack enable pnpm && pnpm install && pnpm build
```

Бинарник Electron для `apps/desktop` (pnpm не запускает install-скрипты пакетов, BUG-011):

```bash
node "$(dirname "$(node -p "require.resolve('electron/package.json', {paths: ['apps/desktop']})")")/install.js"
```

## 3. Что никогда не попадает в репозиторий

| Что | Где хранить |
|---|---|
| Токены, ключи, пароли, `.env` | macOS Keychain или локальный `.env` (в `.gitignore`) |
| Базы сессий `*.db`, `~/.harness/` | локально |
| Веса моделей `*.gguf`, `*.safetensors` | LM Studio |
| Исследования, личные заметки | `.local/` |
| Результаты evals и отложенный набор | `evals/results/`, `evals/holdout/` |

`pre-commit` блокирует такие файлы и строки, похожие на токены. Если установлен `gitleaks`, он проверяет коммит дополнительно.

## 4. Коммиты

Формат — Conventional Commits:

| Тип | Когда |
|---|---|
| `feat:` | новая функция |
| `fix:` | исправление бага (+ запись в `docs/BUGS.md`) |
| `docs:` | только документация |
| `refactor:` | без изменения поведения |
| `test:` / `eval:` | тесты / evals |
| `chore:` | инфраструктура, зависимости |

Пример: `feat(model): discovery через GET /api/v1/models`

## 5. Чек-лист перед каждым коммитом и пушем

```mermaid
flowchart LR
  A[Изменение] --> B[Тесты / evals]
  B --> C[docs/ARCHITECTURE.md<br/>если менялась архитектура]
  C --> D[docs/PROGRESS.md]
  D --> E[docs/LAST_UPDATES.md]
  E --> F{Был баг?}
  F -- да --> G[docs/BUGS.md]
  F -- нет --> H[commit]
  G --> H
  H --> I[push]
```

- [ ] `pnpm check` зелёный (lint + типы + тесты + правило слоёв)
- [ ] `docs/ARCHITECTURE.md` отражает текущее состояние
- [ ] `docs/PROGRESS.md` и `docs/LAST_UPDATES.md` обновлены
- [ ] Баг описан в `docs/BUGS.md` (если был)
- [ ] В сообщении коммита нет ИИ-соавторов

## 6. Ветки

| Ветка | Назначение |
|---|---|
| `main` | всегда рабочее состояние |
| `feat/<фича>`, `fix/<баг>` | работа над одной фичей или багом |

Пушит в GitHub только владелец или агент с его явного разрешения.
