def clamp(x, lo, hi):
    """Ограничивает x диапазоном [lo, hi]. Если lo > hi — ValueError."""
    if lo > hi:
        raise ValueError("lo > hi")
    return max(lo, min(x, hi))
