"""Команда docs."""


def register(sub):
    p = sub.add_parser("docs", help="docs")
    p.add_argument("--out", default='site/', help="Куда собрать")
    p.add_argument("--strict", action="store_true", help="Предупреждения как ошибки")
    return p
