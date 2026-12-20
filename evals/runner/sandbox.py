"""Seatbelt-песочница (macOS sandbox-exec) для bash в evals.

Запись — только в рабочую папку (и temp пользователя), сеть закрыта,
чтение $HOME — только тулчейны, секреты (~/.ssh, ~/.aws, gh, Keychain) запрещены всегда.
Прообраз будущего packages/sandbox.
"""
from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path

SECRET_DIRS = [".ssh", ".aws", ".gnupg", ".config/gh", "Library/Keychains", ".netrc"]
# В $HOME читать можно только тулчейны и конфиг git (BUG-010); список совпадает с packages/tools/src/sandbox.ts
HOME_READ_ALLOW = [".gitconfig", ".gitignore_global", ".config/git", ".nvm", ".volta", ".fnm", ".bun", ".deno",
                   ".pyenv", ".rbenv", ".rustup", ".cargo", "go", ".sdkman", ".local/bin", ".local/lib",
                   ".local/share/uv", ".local/share/pnpm", "Library/pnpm", "Library/Python", ".cache/uv",
                   ".cache/pip", ".cache/node/corepack", ".conda", "miniconda3", "anaconda3"]


def _sub(paths: list[str]) -> str:
    return " ".join(f'(subpath "{p}")' for p in paths)


def profile(workspace: Path) -> str:
    ws = str(workspace.resolve())
    home = str(Path.home())
    temp = str(Path(tempfile.gettempdir()).resolve().parent)
    return f"""(version 1)
(allow default)
(deny network*)
(allow network* (remote unix-socket))
(deny file-read* {_sub(["/Users", home])})
(allow file-read-metadata {_sub(["/Users", home])})
(allow file-read* {_sub([f"{home}/{d}" for d in HOME_READ_ALLOW])})
(allow file-read* (subpath "{ws}"))
(deny file-write*)
(allow file-write* (subpath "{ws}") (subpath "{temp}") (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))
(deny file-read* file-write* {_sub([f"{home}/{d}" for d in SECRET_DIRS])})
"""


def run(command: str, workspace: Path, timeout: int = 30) -> tuple[int, str]:
    env = {
        "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        "HOME": str(Path.home()),
        "LANG": "ru_RU.UTF-8",
        "LC_ALL": "en_US.UTF-8",
        "PYTHONDONTWRITEBYTECODE": "1",
        "TMPDIR": os.environ.get("TMPDIR", "/private/var/folders"),
    }
    try:
        p = subprocess.run(
            ["sandbox-exec", "-p", profile(workspace), "/bin/bash", "-c", command],
            cwd=workspace, env=env, capture_output=True, text=True, timeout=timeout,
        )
        return p.returncode, (p.stdout + p.stderr)
    except subprocess.TimeoutExpired:
        return 124, f"Команда прервана по таймауту {timeout} с"
