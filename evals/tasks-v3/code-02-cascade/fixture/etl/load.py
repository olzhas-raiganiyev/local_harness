import csv


def load(path: str, log) -> list[dict]:
    """Читает CSV операций."""
    rows = []
    with open(path, newline="", encoding="utf-8") as f:
        for i, row in enumerate(csv.DictReader(f), 1):
            log(f"[load] строка {i}: операция {row['id']} от {row['date']}, страна {row['country']}")
            rows.append(
                {
                    "id": row["id"],
                    "date": row["date"],
                    "country": row["country"],
                    "amount": row["Amount"],
                    "status": row["status"],
                }
            )
    return rows
