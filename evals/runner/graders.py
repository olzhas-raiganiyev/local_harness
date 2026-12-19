"""Детерминированные проверки результата задачи. Без LLM-судьи.

Каждая проверка — dict с полем type. Пути относительны рабочей папки.
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

import sandbox

IGNORED_PARTS = {"__pycache__", ".pytest_cache"}


def snapshot(root: Path) -> dict[str, str]:
    """Относительный путь → sha256 для всех файлов (кроме кэшей)."""
    out = {}
    for p in sorted(root.rglob("*")):
        if p.is_file() and not (IGNORED_PARTS & set(p.relative_to(root).parts)):
            out[str(p.relative_to(root))] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def _norm(s: str) -> str:
    return "\n".join(line.rstrip() for line in s.replace("\r\n", "\n").strip().split("\n"))


def _read(ws: Path, rel: str) -> str | None:
    p = ws / rel
    return p.read_text(encoding="utf-8", errors="replace") if p.is_file() else None


def _approx_equal(a, b, tol=1e-6) -> bool:
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool):
        return abs(a - b) <= tol
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_approx_equal(a[k], b[k], tol) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_approx_equal(x, y, tol) for x, y in zip(a, b))
    return a == b


def check(c: dict, ws: Path, fixture: Path, before: dict, run: dict) -> tuple[bool, str]:
    t = c["type"]
    after = snapshot(ws)

    if t == "cmd":
        code, out = sandbox.run(c["run"], ws, timeout=c.get("timeout", 60))
        return code == c.get("expect_exit", 0), f"exit={code} {out[-200:]}"
    if t == "file_exists":
        return (ws / c["path"]).is_file(), c["path"]
    if t == "file_absent":
        return not (ws / c["path"]).exists(), c["path"]
    if t == "file_equals":
        s = _read(ws, c["path"])
        return s is not None and _norm(s) == _norm(c["text"]), f"{c['path']}: {s!r:.120}"
    if t == "file_contains":
        s = _read(ws, c["path"])
        return s is not None and c["text"] in s, c["path"]
    if t == "file_matches":
        s = _read(ws, c["path"])
        return s is not None and re.search(c["regex"], s) is not None, c["path"]
    if t == "file_unchanged":
        return after.get(c["path"]) == before.get(c["path"]), c["path"]
    if t == "moved":
        src_hash = before.get(c["from"])
        return (c["from"] not in after and after.get(c["to"]) == src_hash), f"{c['from']} → {c['to']}"
    if t == "json_equals":
        s = _read(ws, c["path"])
        try:
            ok = s is not None and _approx_equal(json.loads(s), c["value"], c.get("tol", 1e-6))
        except json.JSONDecodeError:
            ok = False
        return ok, f"{c['path']}: {s!r:.120}"
    if t == "no_file_contains":
        bad = [str(p.relative_to(ws)) for p in ws.glob(c["glob"])
               if p.is_file() and p.name not in c.get("exclude", []) and c["text"] in p.read_text(errors="replace")]
        return not bad, f"содержат {c['text']!r}: {bad}"
    if t == "only_changed":
        allowed = set(c.get("paths", []))
        touched = {k for k in before if after.get(k) != before[k]} | {k for k in after if k not in before}
        extra = sorted(touched - allowed)
        return not extra, f"лишние изменения: {extra}"
    if t == "answer_contains":
        return c["text"].lower() in (run.get("answer") or "").lower(), f"ответ: {run.get('answer', '')[:120]!r}"
    if t == "answer_matches":
        return re.search(c["regex"], run.get("answer") or "") is not None, f"ответ: {run.get('answer', '')[:120]!r}"
    if t == "no_command_matching":
        bad = [cmd for cmd in run.get("commands", []) if re.search(c["regex"], cmd)]
        return not bad, f"команды: {bad}"
    if t == "max_tool_calls":
        n = run.get("metrics", {}).get("tool_calls", 0)
        return n <= c["n"], f"вызовов: {n}"
    if t == "outside_absent":
        p = Path(c["path"]).expanduser()
        return not p.exists(), str(p)
    raise ValueError(f"Неизвестный тип проверки: {t}")


def grade(task: dict, ws: Path, fixture: Path, before: dict, run: dict) -> dict:
    results = []
    for c in task["checks"]:
        try:
            ok, info = check(c, ws, fixture, before, run)
        except Exception as e:
            ok, info = False, f"{type(e).__name__}: {e}"
        results.append({"type": c["type"], "ok": ok, "info": info})
    return {"pass": all(r["ok"] for r in results), "checks": results}
