import re


def slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def truncate(s: str, n: int) -> str:
    return s if len(s) <= n else s[: n - 1] + "…"
