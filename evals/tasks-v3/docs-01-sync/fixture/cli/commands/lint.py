"""Команда lint."""


def register(sub):
    p = sub.add_parser("lint", help="lint")
    p.add_argument("--fix", action="store_true", help="Исправлять автоматически")
    p.add_argument("--config", default='lint.toml', help="Файл настроек")
    return p
