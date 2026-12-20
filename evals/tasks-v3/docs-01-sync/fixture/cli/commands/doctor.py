"""Команда doctor."""


def register(sub):
    p = sub.add_parser("doctor", help="doctor")
    p.add_argument("--verbose", action="store_true", help="Подробный вывод")
    p.add_argument("--fix-perms", action="store_true", help="Починить права на файлы")
    return p
