#!/usr/bin/env python3
"""Фаза 0: лёгкие замеры локальной модели через OpenAI-совместимый API (LM Studio).

Что меряет:
  speed    — время до первого токена (TTFT) и скорость генерации
  prefill  — время обработки промпта ~1K/~4K токенов и эффект кэша префикса
  tools    — валидность tool calls: настоящие / «фальшивые» (текстом) / без вызова

Только стандартная библиотека. Запуск:
  python3 -I evals/phase0/probe.py --base-url http://localhost:1235/v1 --model qwen/qwen3.8-27b
Токен (если в LM Studio включена авторизация) берётся из env LMSTUDIO_API_KEY.
Результат: evals/results/phase0-<model>-<время>.json (в .gitignore) + таблица в stdout.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# ── HTTP ───────────────────────────────────────────────────────────────


def _headers() -> dict[str, str]:
    h = {"Content-Type": "application/json"}
    key = os.environ.get("LMSTUDIO_API_KEY")
    if key:
        h["Authorization"] = f"Bearer {key}"
    return h


def chat(base: str, body: dict, timeout: int = 600) -> tuple[dict, float]:
    t = time.perf_counter()
    req = urllib.request.Request(f"{base}/chat/completions", json.dumps(body).encode(), _headers())
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = json.load(r)
    return data, time.perf_counter() - t


def chat_stream(base: str, body: dict, timeout: int = 600) -> dict:
    """Стрим: TTFT по первому непустому delta (content или reasoning), usage из последнего чанка."""
    body = {**body, "stream": True, "stream_options": {"include_usage": True}}
    req = urllib.request.Request(f"{base}/chat/completions", json.dumps(body).encode(), _headers())
    t0 = time.perf_counter()
    ttft = None
    usage: dict = {}
    text = []
    with urllib.request.urlopen(req, timeout=timeout) as r:
        for raw in r:
            line = raw.decode().strip()
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if payload == "[DONE]":
                break
            chunk = json.loads(payload)
            if chunk.get("usage"):
                usage = chunk["usage"]
            for ch in chunk.get("choices", []):
                d = ch.get("delta", {})
                piece = d.get("content") or d.get("reasoning_content") or d.get("reasoning")
                if piece:
                    if ttft is None:
                        ttft = time.perf_counter() - t0
                    text.append(d.get("content") or "")
    total = time.perf_counter() - t0
    out_tok = usage.get("completion_tokens", 0)
    decode_time = max(total - (ttft or 0), 1e-6)
    return {
        "ttft_s": round(ttft or total, 3),
        "total_s": round(total, 3),
        "prompt_tokens": usage.get("prompt_tokens"),
        "completion_tokens": out_tok,
        "decode_tok_s": round((out_tok - 1) / decode_time, 1) if out_tok > 1 else None,
        "text": "".join(text)[:300],
    }


# ── Память ─────────────────────────────────────────────────────────────


def memory_snapshot() -> dict:
    try:
        vm = subprocess.run(["vm_stat"], capture_output=True, text=True, timeout=5).stdout
        ps = int(re.search(r"page size of (\d+)", vm).group(1))

        def pages(label: str) -> float:
            m = re.search(rf"{label}:\s+(\d+)", vm)
            return round(int(m.group(1)) * ps / 2**30, 1) if m else 0.0

        mp = subprocess.run(["memory_pressure"], capture_output=True, text=True, timeout=10).stdout
        free_pct = re.search(r"free percentage: (\d+)%", mp)
        return {
            "free_gb": pages("Pages free"),
            "inactive_gb": pages("Pages inactive"),
            "wired_gb": pages("Pages wired down"),
            "compressed_gb": pages("Pages occupied by compressor"),
            "free_pct": int(free_pct.group(1)) if free_pct else None,
        }
    except Exception as e:  # не macOS или нет утилит
        return {"error": str(e)}


# ── Тест 1: скорость ───────────────────────────────────────────────────


def run_speed(base: str, model: str) -> list[dict]:
    res = []
    for effort in ("none", "low"):
        r = chat_stream(base, {
            "model": model,
            "reasoning_effort": effort,
            "max_tokens": 400,
            "messages": [{"role": "user", "content": "Назови 8 языков программирования, по одному на строку, без пояснений."}],
        })
        res.append({"reasoning_effort": effort, **r})
    return res


# ── Тест 2: prefill и кэш префикса ─────────────────────────────────────

FILLER = (
    "Харнесс хранит события сессии в SQLite, собирает промпт в фиксированном порядке, "
    "вызывает модель, выполняет инструменты в песочнице и пишет результат в журнал. "
)


def run_prefill(base: str, model: str, sizes=(1000, 4000)) -> list[dict]:
    res = []
    for target in sizes:
        # ~1 токен ≈ 3,5 символа для русского текста — грубая оценка, точное число берём из usage
        body_text = FILLER * max(1, int(target * 3.5 / len(FILLER)))
        nonce = uuid.uuid4().hex  # уникальное начало → кэш не помогает
        msgs = [
            {"role": "system", "content": f"[{nonce}] Ты помощник. Отвечай одним словом."},
            {"role": "user", "content": body_text + "\n\nО чём этот текст? Одно слово."},
        ]
        body = {"model": model, "reasoning_effort": "none", "max_tokens": 8, "messages": msgs}
        cold = chat_stream(base, body)
        warm = chat_stream(base, body)  # тот же промпт → должен сработать кэш префикса
        res.append({
            "target_tokens": target,
            "prompt_tokens": cold["prompt_tokens"],
            "cold_ttft_s": cold["ttft_s"],
            "warm_ttft_s": warm["ttft_s"],
            "prefill_tok_s": round(cold["prompt_tokens"] / cold["ttft_s"], 0) if cold["prompt_tokens"] else None,
        })
    return res


# ── Тест 3: tool calling ───────────────────────────────────────────────


def _tool(name: str, desc: str, props: dict, required: list[str]) -> dict:
    return {"type": "function", "function": {
        "name": name, "description": desc,
        "parameters": {"type": "object", "properties": props, "required": required},
    }}


TOOLS = [
    _tool("read_file", "Прочитать текстовый файл. Путь только абсолютный. Пример: {\"path\": \"/Users/me/notes.md\"}",
          {"path": {"type": "string", "description": "Абсолютный путь к файлу"}}, ["path"]),
    _tool("list_dir", "Показать содержимое папки. Пример: {\"path\": \"/tmp\"}",
          {"path": {"type": "string", "description": "Абсолютный путь к папке"}}, ["path"]),
    _tool("write_file", "Записать текст в файл (перезаписывает). Пример: {\"path\": \"/tmp/a.txt\", \"content\": \"hi\"}",
          {"path": {"type": "string"}, "content": {"type": "string"}}, ["path", "content"]),
    _tool("get_time", "Текущее время в часовом поясе IANA. Пример: {\"timezone\": \"Europe/Berlin\"}",
          {"timezone": {"type": "string", "description": "IANA, например Asia/Tokyo"}}, ["timezone"]),
]

SYSTEM = "Ты агент. Если для ответа нужен инструмент — вызови его, не описывай вызов текстом. Если не нужен — отвечай сразу."

# expect: имя инструмента или None (ответ без вызова); check: проверка аргументов первого вызова
TOOL_CASES = [
    {"id": "read", "prompt": "Прочитай файл /Users/demo/project/README.md",
     "expect": "read_file", "check": lambda a: a.get("path") == "/Users/demo/project/README.md"},
    {"id": "list", "prompt": "Что лежит в папке /tmp/demo?",
     "expect": "list_dir", "check": lambda a: a.get("path", "").rstrip("/") == "/tmp/demo"},
    {"id": "write", "prompt": "Создай файл /tmp/demo/hello.txt с текстом «привет»",
     "expect": "write_file", "check": lambda a: a.get("path") == "/tmp/demo/hello.txt" and "привет" in a.get("content", "")},
    {"id": "time", "prompt": "Сколько сейчас времени в Алматы?",
     "expect": "get_time", "check": lambda a: "almaty" in a.get("timezone", "").lower()},
    {"id": "no_tool", "prompt": "Сколько будет 17 + 25? Ответь числом.",
     "expect": None, "check": None},
    {"id": "en_list", "prompt": "List the files in /var/log",
     "expect": "list_dir", "check": lambda a: a.get("path", "").rstrip("/") == "/var/log"},
    {"id": "parallel", "prompt": "Прочитай оба файла: /a/1.txt и /a/2.txt",
     "expect": "read_file", "check": lambda a: a.get("path") in ("/a/1.txt", "/a/2.txt")},
    {"id": "after_result", "prompt": None, "expect": None, "check": None, "history": [
        {"role": "user", "content": "Что написано в /Users/demo/project/README.md?"},
        {"role": "assistant", "content": None, "tool_calls": [{"id": "call_1", "type": "function",
         "function": {"name": "read_file", "arguments": "{\"path\": \"/Users/demo/project/README.md\"}"}}]},
        {"role": "tool", "tool_call_id": "call_1", "content": "# Orion\nЛокальный агент для заметок."},
    ], "answer_contains": "Orion"},
]

FAKE_RE = re.compile(r"<tool_call>|\"name\"\s*:\s*\"(read_file|list_dir|write_file|get_time)\"|\b(read_file|list_dir|write_file|get_time)\s*\(")


def classify(msg: dict) -> str:
    if msg.get("tool_calls"):
        return "tool_call"
    if FAKE_RE.search(msg.get("content") or ""):
        return "fake"
    return "text"


def run_tools(base: str, model: str, efforts=("none", "low")) -> list[dict]:
    res = []
    for effort in efforts:
        for case in TOOL_CASES:
            msgs = [{"role": "system", "content": SYSTEM}]
            msgs += case.get("history") or [{"role": "user", "content": case["prompt"]}]
            body = {"model": model, "reasoning_effort": effort, "max_tokens": 1024,
                    "tools": TOOLS, "tool_choice": "auto", "messages": msgs}
            try:
                data, dt = chat(base, body)
            except urllib.error.HTTPError as e:
                res.append({"case": case["id"], "effort": effort, "error": f"HTTP {e.code}"})
                continue
            msg = data["choices"][0]["message"]
            kind = classify(msg)
            calls = msg.get("tool_calls") or []
            name, args_ok, args = None, None, None
            if calls:
                fn = calls[0]["function"]
                name = fn["name"]
                try:
                    args = json.loads(fn["arguments"] or "{}")
                    args_ok = True
                except json.JSONDecodeError:
                    args_ok = False
            if case["expect"] is None:
                ok = kind == "text" and (case.get("answer_contains") is None or case["answer_contains"] in (msg.get("content") or ""))
            else:
                ok = kind == "tool_call" and name == case["expect"] and args_ok and case["check"](args)
            res.append({
                "case": case["id"], "effort": effort, "ok": bool(ok), "kind": kind,
                "tool": name, "n_calls": len(calls), "args_valid_json": args_ok,
                "latency_s": round(dt, 2), "completion_tokens": data.get("usage", {}).get("completion_tokens"),
                "content": (msg.get("content") or "")[:160],
            })
    return res


# ── main ───────────────────────────────────────────────────────────────


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--base-url", default=os.environ.get("HARNESS_BASE_URL", "http://localhost:1234/v1"))
    p.add_argument("--model", required=True)
    p.add_argument("--only", choices=["speed", "prefill", "tools"], action="append")
    a = p.parse_args()
    base = a.base_url.rstrip("/")
    only = set(a.only or ["speed", "prefill", "tools"])

    report: dict = {"model": a.model, "base_url": base, "started": time.strftime("%Y-%m-%dT%H:%M:%S"),
                    "memory_before": memory_snapshot()}
    if "speed" in only:
        report["speed"] = run_speed(base, a.model)
    if "prefill" in only:
        report["prefill"] = run_prefill(base, a.model)
    if "tools" in only:
        report["tools"] = run_tools(base, a.model)
    report["memory_after"] = memory_snapshot()

    out = ROOT / "evals" / "results" / f"phase0-{a.model.replace('/', '_')}-{time.strftime('%Y%m%d-%H%M%S')}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"\n# {a.model}\nпамять до: {report['memory_before']}\nпамять после: {report['memory_after']}")
    for r in report.get("speed", []):
        print(f"speed  effort={r['reasoning_effort']:4} ttft={r['ttft_s']}s decode={r['decode_tok_s']} tok/s out={r['completion_tokens']}")
    for r in report.get("prefill", []):
        print(f"prefill {r['prompt_tokens']} tok: cold={r['cold_ttft_s']}s warm={r['warm_ttft_s']}s ≈{r['prefill_tok_s']} tok/s")
    if report.get("tools"):
        for effort in sorted({r["effort"] for r in report["tools"]}):
            rows = [r for r in report["tools"] if r["effort"] == effort]
            okn = sum(r.get("ok", False) for r in rows)
            fake = sum(r.get("kind") == "fake" for r in rows)
            print(f"tools  effort={effort:4} ok={okn}/{len(rows)} fake={fake}")
            for r in rows:
                print(f"   {r['case']:12} ok={r.get('ok')!s:5} kind={r.get('kind')} tool={r.get('tool')} calls={r.get('n_calls')} {r.get('latency_s')}s")
    print(f"\nJSON: {out.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
