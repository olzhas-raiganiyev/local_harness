# evals — замеры качества агента

Детерминированные проверки, без LLM-судьи. Каждая задача — рабочая папка (fixture), промпт и список проверок.

## Структура

```
evals/
├── phase0/probe.py          # лёгкие замеры модели: скорость, prefill, кэш, одношаговые tool calls
├── runner/
│   ├── agent.py             # мини-агент harness-zero: цикл модель ⇄ инструменты, ремонт фальшивых вызовов
│   ├── tools.py             # 7 инструментов: read_file, write_file, edit_file, list_dir, glob, grep, bash
│   ├── sandbox.py           # Seatbelt: запись только в рабочую папку, сеть закрыта, секреты не читаются
│   ├── graders.py           # типы проверок
│   └── run_suite.py         # прогон набора и самопроверка грейдеров
├── builders/build_v2.py     # сборщик набора v2 (детерминированный, seed)
├── tasks-v2/<id>/           # набор v2: 12 длинных задач (10–30 шагов, max_steps 30)
├── builders/build_v3.py     # сборщик набора v3 (сам проверяет фикстуры)
├── tasks-v3/<id>/           # набор v3: 6 задач на 30+ шагов (max_steps 60), проверка компакции
├── builders/build_memory.py # сборщик набора memory
├── tasks-memory/<id>/       # набор memory: 8 задач из 2–3 сессий с общей памятью
├── builders/build_docs.py   # сборщик набора docs (uv run, macOS)
├── tasks-docs/<id>/         # набор docs: 15 задач с документами, картинками, звуком и видео
├── builders/build_web.py    # сборщик набора web
├── tasks-web/<id>/          # набор web: 10 задач на тестовых сайтах (сайты — apps/cli/src/eval/sites.ts)
├── builders/build_learn.py  # сборщик набора learn
├── tasks-learn/<id>/        # набор learn: 17 задач для самообучения (повторы, готовые чаты, чужое «запомни»)
├── tasks/<id>/
│   ├── task.json            # id, category, prompt, checks
│   ├── fixture/             # исходное состояние рабочей папки
│   ├── setup.sh             # необязательно: досоздаёт файлы, которых нет в git (звук, видео)
│   └── solve.sh             # эталонное решение (только для самопроверки)
├── results/                 # отчёты прогонов (вне git)
├── runs/                    # рабочие папки и трейсы (вне git)
└── holdout/                 # отложенные задачи владельца (вне git, агентам не показывать)
```

## Запуск (с фазы 1 — `harness eval`, D-033)

Самопроверка грейдеров (без решения задача падает, с эталоном проходит):

```bash
node apps/cli/dist/main.js eval --self-test
```

Прогон модели (по умолчанию — загруженная в LM Studio):

```bash
HARNESS_BASE_URL=http://localhost:1235/v1 node apps/cli/dist/main.js eval --effort none
```

Набор v2 (длинные задачи): `harness eval --set v2`, самопроверка — `harness eval --set v2 --self-test`. Пересобрать фикстуры: `python3 -I evals/builders/build_v2.py`.

Набор v3 (30+ шагов, P2-02): `harness eval --set v3`, с эмуляцией малого окна — `harness eval --set v3 --context 16384` (промпт больше окна → `context_overflow`). Пересобрать: `python3 -I evals/builders/build_v3.py`. Результаты — `docs/evals/v3.md`.
Набор memory (несколько сессий подряд, P3-01): `harness eval --set memory --parallel 4`. Пересобрать: `python3 -I evals/builders/build_memory.py`. Результаты — `docs/evals/memory.md`.
Набор docs (документы, картинки, звук, видео, P4-01): `harness eval --set docs --parallel 3`. Пересобрать: `uv run evals/builders/build_docs.py`. Результаты — `docs/evals/docs.md`.
Набор web (тестовые сайты, P5-01): `harness eval --set web`. Пересобрать: `python3 -I evals/builders/build_web.py`. Результаты — `docs/evals/web.md`.
Набор learn (самообучение, P6-04): `harness eval --set learn`; повторные задачи с идеальной памятью — `harness eval --set learn "repeat-*" --ideal-memory`. Пересобрать: `python3 -I evals/builders/build_learn.py`. Результаты — `docs/evals/learn.md`.
Маски задач: `harness eval "code-*" "sec-*"`. Отложенный набор: `--holdout`. Параллельно: `--parallel 2`. Токен LM Studio: env `LMSTUDIO_API_KEY`.
Отчёты: `evals/results/harness-<модель>-<effort>-<время>.json|md`; трейсы задач (события JSONL + оценка): `evals/runs/<время>/<задача>/`.

Грейдеры перенесены в `apps/cli/src/eval/graders.ts` один в один; тест следит, что самопроверка на этом наборе даёт 24/24, как и у Python-версии.

## Мини-агент фазы 0 (справочно)

`evals/runner/` — Python-прототип, на котором сделаны замеры фазы 0. Оставлен для сравнения:

```bash
python3 -I evals/runner/run_suite.py --self-test
```

```bash
python3 -I evals/runner/run_suite.py --base-url http://localhost:1235/v1 --model qwen/qwen3.8-27b --effort none
```
