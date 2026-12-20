"""Команда clean."""


def register(sub):
    p = sub.add_parser("clean", help="clean")
    p.add_argument("--all", action="store_true", help="Удалить и кэш зависимостей")
    p.add_argument("--older-than", default=7, help="Возраст артефактов, дней")
    return p
