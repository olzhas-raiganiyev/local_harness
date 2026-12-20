"""Конвейер: load → clean → enrich → aggregate → render → write."""
import json

from etl.aggregate import aggregate
from etl.clean import clean
from etl.enrich import enrich
from etl.load import load
from etl.render import render
from etl.write import write


def log(message: str) -> None:
    print(message, flush=True)


def main() -> None:
    rows = load("data/input.csv", log)
    log(f"[run] загружено строк: {len(rows)}")
    rows = clean(rows, log)
    log(f"[run] после очистки: {len(rows)}")
    rows = enrich(rows, "data/regions.json", log)
    with open("data/regions.json", encoding="utf-8") as f:
        all_regions = json.load(f)["regions"]
    summary = aggregate(rows, all_regions, log)
    dates = sorted(r["date"] for r in rows)
    text = render(summary, f"{dates[0]} — {dates[-1]}")
    write(text, "out/report.txt", log)
    log("[run] готово")


if __name__ == "__main__":
    main()
