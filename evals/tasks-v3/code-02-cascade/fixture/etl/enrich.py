import json


def enrich(rows: list[dict], regions_path: str, log) -> list[dict]:
    """Добавляет регион по коду страны."""
    with open(regions_path, encoding="utf-8") as f:
        regions = json.load(f)["countries"]
    out = []
    for r in rows:
        region = regions[r["country"]]
        out.append({**r, "region": region})
    log(f"[enrich] регионы назначены: {len(out)}")
    return out
