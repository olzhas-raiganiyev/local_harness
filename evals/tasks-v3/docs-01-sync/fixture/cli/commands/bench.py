"""Команда bench."""


def register(sub):
    p = sub.add_parser("bench", help="bench")
    p.add_argument("--runs", default=10, help="Число прогонов")
    p.add_argument("--warmup", default=2, help="Прогрев, прогонов")
    p.add_argument("--json", action="store_true", help="Вывод в JSON")
    return p
