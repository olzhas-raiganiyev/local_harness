"""Команда release."""


def register(sub):
    p = sub.add_parser("release", help="release")
    p.add_argument("--bump", default='patch', help="Какую часть версии поднять")
    p.add_argument("--sign", action="store_true", help="Подписать артефакты")
    p.add_argument("--notes", default='CHANGELOG.md', help="Файл заметок")
    return p
