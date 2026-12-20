from .core import dist


def route_length(points):
    return sum(dist(p, q) for p, q in zip(points, points[1:]))
