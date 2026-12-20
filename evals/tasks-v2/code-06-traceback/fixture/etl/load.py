import csv

from .parse import parse_amount


def load(path):
    with open(path, newline="", encoding="utf-8") as f:
        return [(r["category"].strip(), parse_amount(r["amount"])) for r in csv.DictReader(f)]
