"""Команда deploy."""


def register(sub):
    p = sub.add_parser("deploy", help="deploy")
    p.add_argument("--env", default='staging', help="Окружение")
    p.add_argument("--tag", default='latest', help="Тег образа")
    p.add_argument("--dry-run", action="store_true", help="Только показать план")
    p.add_argument("--region", default='eu-central', help="Регион")
    return p
