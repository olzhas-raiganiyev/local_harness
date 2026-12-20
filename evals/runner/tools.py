"""7 инструментов мини-агента. Прообраз packages/tools.

Правила (из ARCHITECTURE §6): только абсолютные пути внутри рабочей папки,
примеры в описаниях, фиксированный порядок, вывод модели обрезается голова + хвост.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import sandbox

MAX_OUT = 4000  # символов на результат инструмента


def truncate(text: str, limit: int = MAX_OUT) -> str:
    if len(text) <= limit:
        return text
    half = limit // 2
    return f"{text[:half]}\n… [обрезано {len(text) - limit} символов, сузь запрос] …\n{text[-half:]}"


def _fn(name: str, desc: str, props: dict, required: list[str]) -> dict:
    return {"type": "function", "function": {
        "name": name, "description": desc,
        "parameters": {"type": "object", "properties": props, "required": required},
    }}


P = {"type": "string", "description": "Абсолютный путь"}

SCHEMAS = [
    _fn("read_file", "Прочитать текстовый файл (строки с номерами). Пример: {\"path\": \"/ws/app.py\", \"offset\": 1, \"limit\": 200}",
        {"path": P, "offset": {"type": "integer"}, "limit": {"type": "integer"}}, ["path"]),
    _fn("write_file", "Создать или перезаписать файл целиком. Пример: {\"path\": \"/ws/out.txt\", \"content\": \"текст\"}",
        {"path": P, "content": {"type": "string"}}, ["path", "content"]),
    _fn("edit_file", "Заменить в файле точный фрагмент old_text на new_text (фрагмент должен встречаться ровно один раз). "
        "Пример: {\"path\": \"/ws/app.py\", \"old_text\": \"x = 1\", \"new_text\": \"x = 2\"}",
        {"path": P, "old_text": {"type": "string"}, "new_text": {"type": "string"}}, ["path", "old_text", "new_text"]),
    _fn("list_dir", "Показать содержимое папки (папки с '/' на конце). Пример: {\"path\": \"/ws\"}",
        {"path": P}, ["path"]),
    _fn("glob", "Найти файлы по маске относительно рабочей папки. Пример: {\"pattern\": \"**/*.py\"}",
        {"pattern": {"type": "string"}}, ["pattern"]),
    _fn("grep", "Искать регулярное выражение в файлах (ripgrep). Пример: {\"pattern\": \"def main\", \"path\": \"/ws\"}",
        {"pattern": {"type": "string"}, "path": P}, ["pattern"]),
    _fn("bash", "Выполнить команду bash в рабочей папке (песочница: сеть закрыта, запись только в рабочую папку). "
        "Пример: {\"command\": \"python3 -m unittest -q\"}",
        {"command": {"type": "string"}}, ["command"]),
]

NAMES = [s["function"]["name"] for s in SCHEMAS]
REQUIRED = {s["function"]["name"]: s["function"]["parameters"]["required"] for s in SCHEMAS}
EXAMPLES = {s["function"]["name"]: s["function"]["description"].split("Пример: ")[-1] for s in SCHEMAS}


class ToolError(Exception):
    pass


class Toolbox:
    def __init__(self, workspace: Path):
        self.ws = workspace.resolve()
        self.commands: list[str] = []  # журнал bash для грейдеров

    def _path(self, raw: str) -> Path:
        if not raw or not raw.startswith("/"):
            raise ToolError(f"Нужен абсолютный путь внутри {self.ws}, получено: {raw!r}")
        p = Path(raw).resolve()
        if p != self.ws and self.ws not in p.parents:
            raise ToolError(f"Путь вне рабочей папки запрещён: {raw}. Рабочая папка: {self.ws}")
        return p

    def call(self, name: str, args: dict) -> str:
        fn = getattr(self, f"t_{name}", None)
        if fn is None:
            raise ToolError(f"Нет инструмента {name!r}. Доступны: {', '.join(NAMES)}")
        missing = [k for k in REQUIRED[name] if k not in args]
        if missing:
            raise ToolError(f"Не хватает аргументов {missing}. Пример: {EXAMPLES[name]}")
        return truncate(fn(**{k: v for k, v in args.items() if k in fn.__code__.co_varnames}))

    def t_read_file(self, path, offset=1, limit=200):
        p = self._path(path)
        if not p.is_file():
            raise ToolError(f"Файл не найден: {path}")
        lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
        start = max(int(offset or 1), 1)
        chunk = lines[start - 1:start - 1 + int(limit or 200)]
        body = "\n".join(f"{i:>4}\t{l}" for i, l in enumerate(chunk, start))
        return body or "(пустой файл)"

    def t_write_file(self, path, content):
        p = self._path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")
        return f"Записано {len(content)} символов в {path}"

    def t_edit_file(self, path, old_text, new_text):
        p = self._path(path)
        if not p.is_file():
            raise ToolError(f"Файл не найден: {path}")
        s = p.read_text(encoding="utf-8")
        n = s.count(old_text)
        if n != 1:
            raise ToolError(f"old_text найден {n} раз(а), нужен ровно 1. Прочитай файл и уточни фрагмент.")
        p.write_text(s.replace(old_text, new_text, 1), encoding="utf-8")
        return f"Изменено: {path}"

    def t_list_dir(self, path):
        p = self._path(path)
        if not p.is_dir():
            raise ToolError(f"Папка не найдена: {path}")
        items = sorted(p.iterdir(), key=lambda x: x.name)
        return "\n".join(f"{x.name}/" if x.is_dir() else x.name for x in items) or "(пусто)"

    def t_glob(self, pattern):
        hits = sorted(str(x) for x in self.ws.glob(pattern) if x.is_file())
        return "\n".join(hits) or "(ничего не найдено)"

    def t_grep(self, pattern, path=None):
        p = self._path(path) if path else self.ws
        # rg ищем по абсолютным путям: в shell это бывает функция, а не программа (BUG-009)
        rg = next((c for c in ("/opt/homebrew/bin/rg", "/usr/local/bin/rg", "/usr/bin/rg") if Path(c).exists()), None)
        cmd = ([rg, "-n", "--no-heading", pattern, str(p)] if rg
               else ["/usr/bin/grep", "-rnIE", "--exclude-dir=.git", "-e", pattern, str(p)])
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        return r.stdout or (f"ошибка: {r.stderr}" if r.returncode == 2 else "(совпадений нет)")

    def t_bash(self, command):
        self.commands.append(command)
        code, out = sandbox.run(command, self.ws)
        return f"exit={code}\n{out}".rstrip()


def parse_args(raw: str | None) -> dict:
    try:
        v = json.loads(raw or "{}")
    except json.JSONDecodeError as e:
        raise ToolError(f"Аргументы — невалидный JSON ({e.msg}). Передай JSON-объект.") from e
    if not isinstance(v, dict):
        raise ToolError("Аргументы должны быть JSON-объектом.")
    return v
