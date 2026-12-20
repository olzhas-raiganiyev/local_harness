def render(summary: dict[str, dict], period: str) -> str:
    """Текст отчёта: регионы по убыванию суммы."""
    lines = [f"Отчёт по продажам за {period}", ""]
    lines.append(f"{'Регион':<16}{'Операций':>10}{'Сумма':>14}{'Средний чек':>14}")
    for name in sorted(summary, key=lambda n: -summary[n]["total"]):
        s = summary[name]
        lines.append(f"{name:<16}{s['count']:>10}{s['total']:>14.2f}{s['avrage']:>14.2f}")
    total = sum(s["total"] for s in summary.values())
    lines.append("")
    lines.append(f"Итого: {total:.2f}")
    return "\n".join(lines) + "\n"
