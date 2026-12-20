from . import core


def nearest(p, candidates):
    return min(candidates, key=lambda c: core.dist(p, c))
