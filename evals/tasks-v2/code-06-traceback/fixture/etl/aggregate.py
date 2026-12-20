def average(xs):
    return sum(xs) / len(xs)


def report(rows):
    out = {}
    for cat in sorted({c for c, _ in rows}):
        vals = [a for c, a in rows if c == cat and a is not None]
        out[cat] = {"count": len(vals), "total": round(sum(vals), 2), "avg": round(average(vals), 2)}
    return out
