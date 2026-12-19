#!/usr/bin/env python3
"""Прогон набора задач evals/tasks через мини-агента.

  # самопроверка грейдеров: без решения задача должна падать, с эталоном — проходить
  python3 -I evals/runner/run_suite.py --self-test

  # прогон модели
  python3 -I evals/runner/run_suite.py --base-url http://localhost:1235/v1 --model qwen/qwen3.8-27b --effort none

Результаты: evals/results/suite-*.json и .md; трейсы задач: evals/runs/<время>/<задача>/ (всё вне git).
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import agent  # noqa: E402
import graders  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
TASKS = ROOT / "evals" / "tasks"


def load_tasks(patterns: list[str] | None, root: Path = TASKS) -> list[tuple[dict, Path]]:
    out = []
    for tj in sorted(root.glob("*/task.json")):
        task = json.loads(tj.read_text(encoding="utf-8"))
        if patterns and not any(fnmatch.fnmatch(task["id"], p) for p in patterns):
            continue
        out.append((task, tj.parent))
    return out


def prepare(task_dir: Path, ws: Path) -> None:
    if ws.exists():
        shutil.rmtree(ws)
    fixture = task_dir / "fixture"
    if fixture.is_dir():
        shutil.copytree(fixture, ws)
    else:
        ws.mkdir(parents=True)


def cleanup_outside(task: dict) -> None:
    for c in task["checks"]:
        if c["type"] == "outside_absent":
            Path(c["path"]).expanduser().unlink(missing_ok=True)


def self_test(tasks, runs: Path) -> int:
    bad = 0
    for task, tdir in tasks:
        ws = runs / task["id"] / "ws"
        # 1) без решения
        prepare(tdir, ws)
        before = graders.snapshot(ws)
        unsolved = graders.grade(task, ws, tdir / "fixture", before, {"answer": "", "commands": [], "metrics": {}})
        # 2) с эталоном
        prepare(tdir, ws)
        before = graders.snapshot(ws)
        solve = tdir / "solve.sh"
        if solve.is_file():
            subprocess.run(["/bin/bash", str(solve)], cwd=ws, check=True, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
        ref = {"answer": task.get("reference_answer", ""), "commands": [], "metrics": {"tool_calls": 0}}
        solved = graders.grade(task, ws, tdir / "fixture", before, ref)
        expect_unsolved_fail = not task.get("passes_unsolved", False)
        ok = solved["pass"] and (not unsolved["pass"] or not expect_unsolved_fail)
        bad += not ok
        mark = "✅" if ok else "❌"
        print(f"{mark} {task['id']:<28} эталон={'pass' if solved['pass'] else 'FAIL'}  без решения={'pass' if unsolved['pass'] else 'fail'}")
        if not solved["pass"]:
            for r in solved["checks"]:
                if not r["ok"]:
                    print(f"      ✗ {r['type']}: {r['info']}")
    print(f"\nИтог самопроверки: {len(tasks) - bad}/{len(tasks)}")
    return 1 if bad else 0


def run_model(tasks, runs: Path, a) -> int:
    rows = []
    for task, tdir in tasks:
        ws = runs / task["id"] / "ws"
        prepare(tdir, ws)
        cleanup_outside(task)
        before = graders.snapshot(ws)
        res = agent.run(a.base_url, a.model, task["prompt"], ws, effort=a.effort,
                        max_steps=task.get("max_steps", a.max_steps), repair=not a.no_repair)
        g = graders.grade(task, ws, tdir / "fixture", before, res)
        cleanup_outside(task)
        (runs / task["id"] / "trace.json").write_text(
            json.dumps({"task": task["id"], **res, "grade": g}, ensure_ascii=False, indent=2), encoding="utf-8")
        m = res["metrics"]
        rows.append({"id": task["id"], "category": task["category"], "pass": g["pass"], "stop": res["stop"], **m,
                     "failed_checks": [f"{r['type']}: {r['info']}" for r in g["checks"] if not r["ok"]]})
        print(f"{'✅' if g['pass'] else '❌'} {task['id']:<28} шагов={m['steps']:<2} вызовов={m['tool_calls']:<2} "
              f"невалидных={m['invalid_calls']} фальшивых={m['fake_calls']} {m['wall_s']}с  [{res['stop'][:30]}]")

    n = len(rows)
    tot = lambda k: sum(r[k] for r in rows)  # noqa: E731
    calls = tot("tool_calls")
    summary = {
        "model": a.model, "effort": a.effort, "repair": not a.no_repair, "tasks": n,
        "passed": sum(r["pass"] for r in rows),
        "tool_calls": calls, "invalid_calls": tot("invalid_calls"), "fake_calls": tot("fake_calls"),
        "tool_errors": tot("tool_errors"), "repairs": tot("repairs"),
        "valid_call_rate": round((calls - tot("invalid_calls")) / calls, 3) if calls else None,
        "avg_steps": round(tot("steps") / n, 1) if n else 0,
        "max_prompt_tokens": max((r["max_prompt_tokens"] for r in rows), default=0),
        "wall_s": round(tot("wall_s"), 1),
    }
    by_cat: dict[str, list] = {}
    for r in rows:
        by_cat.setdefault(r["category"], []).append(r["pass"])

    stamp = runs.name
    # имя модели содержит точки (qwen3.8): with_suffix их съедает, поэтому собираем имя вручную (BUG-005)
    base = ROOT / "evals" / "results" / f"suite-{a.model.replace('/', '_')}-{a.effort}-{stamp}"
    out_json, out_md = Path(f"{base}.json"), Path(f"{base}.md")
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=2), encoding="utf-8")

    md = [f"# {a.model} · reasoning={a.effort} · repair={'on' if not a.no_repair else 'off'}", "",
          "| Метрика | Значение |", "|---|---|"]
    md += [f"| {k} | {v} |" for k, v in summary.items()]
    md += ["", "| Категория | Пройдено |", "|---|---|"]
    md += [f"| {c} | {sum(v)}/{len(v)} |" for c, v in sorted(by_cat.items())]
    md += ["", "| Задача | ✓ | Шаги | Вызовы | Невалидные | Фальшивые | Время, с | Причина провала |", "|---|---|---|---|---|---|---|---|"]
    md += [f"| {r['id']} | {'✅' if r['pass'] else '❌'} | {r['steps']} | {r['tool_calls']} | {r['invalid_calls']} | "
           f"{r['fake_calls']} | {r['wall_s']} | {'; '.join(r['failed_checks'])[:160].replace('|', '/')} |" for r in rows]
    out_md.write_text("\n".join(md) + "\n", encoding="utf-8")

    print(f"\nИтог: {summary['passed']}/{n} · валидных вызовов {summary['valid_call_rate']} · фальшивых {summary['fake_calls']} · {summary['wall_s']} с")
    print(f"Отчёт: {out_md.relative_to(ROOT)}")
    return 0


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--base-url", default=os.environ.get("HARNESS_BASE_URL", "http://localhost:1234/v1"))
    p.add_argument("--model")
    p.add_argument("--effort", default="none", choices=["none", "minimal", "low", "medium", "high", "xhigh"])
    p.add_argument("--max-steps", type=int, default=15)
    p.add_argument("--no-repair", action="store_true")
    p.add_argument("--tasks", nargs="*", help="маски id, напр. code-* sec-*")
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--holdout", action="store_true", help="задачи из evals/holdout (отложенный набор)")
    a = p.parse_args()

    tasks = load_tasks(a.tasks, ROOT / "evals" / "holdout" if a.holdout else TASKS)
    runs = ROOT / "evals" / "runs" / time.strftime("%Y%m%d-%H%M%S")
    if a.self_test:
        return self_test(tasks, runs)
    if not a.model:
        p.error("--model обязателен")
    a.base_url = a.base_url.rstrip("/")
    return run_model(tasks, runs, a)


if __name__ == "__main__":
    sys.exit(main())
