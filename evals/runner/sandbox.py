"""Seatbelt-песочница (macOS sandbox-exec) для bash в evals.

Запись — только в рабочую папку (и системный temp), сеть закрыта,
чтение секретов (~/.ssh, ~/.aws, gh, Keychain) запрещено.
Прообраз будущего packages/sandbox.
"""
from __future__ import annotations

import os
import subprocess
from pathlib import Path

SECRET_DIRS = [".ssh", ".aws", ".gnupg", ".config/gh", "Library/Keychains", ".netrc"]


def profile(workspace: Path) -> str:
    ws = str(workspace.resolve())
    home = str(Path.home())
    secrets = " ".join(f'(subpath "{home}/{d}")' for d in SECRET_DIRS)
    return f"""(version 1)
(allow default)
(deny network*)
(allow network* (remote unix-socket))
(deny file-read* {secrets})
(deny file-write*)
(allow file-write* (subpath "{ws}") (subpath "/private/var/folders") (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))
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
