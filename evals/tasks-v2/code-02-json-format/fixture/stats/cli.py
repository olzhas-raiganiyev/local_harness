import argparse

from .compute import mean, median, stdev
from .render import render_text


def load(path):
    with open(path, encoding="utf-8") as f:
        return [float(line) for line in f if line.strip() and not line.lstrip().startswith("#")]


def compute_all(xs):
    return {
        "count": len(xs),
        "mean": round(mean(xs), 3),
        "median": round(median(xs), 3),
        "stdev": round(stdev(xs), 3),
    }


def main(argv=None):
    p = argparse.ArgumentParser(prog="stats")
    p.add_argument("path")
    p.add_argument("--format", choices=["text"], default="text")
    a = p.parse_args(argv)
    print(render_text(compute_all(load(a.path))))
    return 0
