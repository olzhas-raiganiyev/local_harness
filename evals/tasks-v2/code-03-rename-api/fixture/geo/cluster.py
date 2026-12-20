from . import core


def within(center, points, radius_km):
    """Точки не дальше radius_km от center, по возрастанию расстояния (см. dist(a, b))."""
    hits = sorted((core.dist(center, p), p) for p in points)
    return [p for d, p in hits if d <= radius_km]
