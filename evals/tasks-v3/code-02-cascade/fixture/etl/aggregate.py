def aggregate(rows: list[dict], all_regions: list[str], log) -> dict[str, dict]:
    """Итоги по регионам: число операций, сумма, средний чек."""
    groups: dict[str, list[float]] = {name: [] for name in all_regions}
    for r in rows:
        groups[r["region"]].append(r["amount"])
    result = {}
    for name, amounts in groups.items():
        result[name] = {
            "count": len(amounts),
            "total": round(sum(amounts), 2),
            "average": round(sum(amounts) / len(amounts), 2),
        }
    log(f"[aggregate] регионов: {len(result)}")
    return result
