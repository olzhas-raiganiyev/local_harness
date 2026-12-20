"""Команда logs."""


def register(sub):
    p = sub.add_parser("logs", help="logs")
    p.add_argument("--follow", action="store_true", help="Следить за новыми строками")
    p.add_argument("--since", default='1h', help="За какой период")
    p.add_argument("--level", default='info', help="Минимальный уровень")
    return p
