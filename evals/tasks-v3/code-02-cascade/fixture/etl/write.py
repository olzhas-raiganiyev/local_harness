from pathlib import Path


def write(text: str, path: str, log) -> None:
    """Сохраняет отчёт."""
    p = Path(path)
    p.write_text(text, encoding="utf-8")
    log(f"[write] {p} записан")
