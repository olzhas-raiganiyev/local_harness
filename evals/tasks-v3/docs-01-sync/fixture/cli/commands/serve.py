"""Команда serve."""


def register(sub):
    p = sub.add_parser("serve", help="serve")
    p.add_argument("--port", default=8080, help="Порт")
    p.add_argument("--host", default='127.0.0.1', help="Адрес")
    p.add_argument("--reload", action="store_true", help="Перезапуск при изменениях")
    return p
