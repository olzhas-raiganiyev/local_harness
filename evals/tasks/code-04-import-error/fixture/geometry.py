from shape import circle_area


def total_area(radii):
    return round(sum(circle_area(r) for r in radii), 2)
