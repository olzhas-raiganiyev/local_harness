"""Команда test."""


def register(sub):
    p = sub.add_parser("test", help="test")
    p.add_argument("--pattern", default='test_*.py', help="Маска файлов тестов")
    p.add_argument("--timeout", default=120, help="Таймаут одного теста, с")
    p.add_argument("--failfast", action="store_true", help="Остановиться на первой ошибке")
    return p
