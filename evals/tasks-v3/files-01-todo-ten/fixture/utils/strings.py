"""Строковые утилиты."""


def snake(s: str) -> str:
    """"Hello World" → "hello_world"."""
    return "_".join(s.lower().split())
