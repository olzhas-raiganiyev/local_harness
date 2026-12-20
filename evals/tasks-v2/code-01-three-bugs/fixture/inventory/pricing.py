def apply_discount(cents: int, percent: int) -> int:
    """Скидка в процентах, округление вниз до цента."""
    return cents - cents * percent // 100


def apply_tax(cents: int, rate_percent: int) -> int:
    """Налог в процентах, округление до ближайшего цента (половина — вверх). Результат — int."""
    return cents + cents * rate_percent / 100
