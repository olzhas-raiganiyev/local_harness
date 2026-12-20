"""Команда db."""


def register(sub):
    p = sub.add_parser("db", help="db")
    p.add_argument("--migrate", action="store_true", help="Применить миграции")
    p.add_argument("--url", default='sqlite:///app.db', help="Строка подключения")
    p.add_argument("--seed", action="store_true", help="Заполнить тестовыми данными")
    return p
