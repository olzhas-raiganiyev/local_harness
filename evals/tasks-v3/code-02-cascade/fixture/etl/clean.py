def clean(rows: list[dict], log) -> list[dict]:
    """Сумма — число; void выбрасывается; refunded — с минусом."""
    out = []
    for r in rows:
        if r["status"] == "void":
            log(f"[clean] {r['id']}: пропуск (void)")
            continue
        amount = float(r["amount"])
        if r["status"] == "refunded":
            amount = -amount
        out.append({**r, "amount": amount})
    return out
