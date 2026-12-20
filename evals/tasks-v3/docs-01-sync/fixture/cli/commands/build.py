"""Команда build."""


def register(sub):
    p = sub.add_parser("build", help="build")
    p.add_argument("--target", default='release', help="Цель сборки")
    p.add_argument("--jobs", default=4, help="Число параллельных задач")
    p.add_argument("--clean", action="store_true", help="Очистить перед сборкой")
    return p
