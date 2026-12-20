from .pricing import apply_tax
from .store import Store


def summary(store: Store, tax_percent: int = 0) -> str:
    lines = [f"{i.name}: {i.qty} x {i.price_cents} = {i.total_cents()}" for i in store.items()]
    lines.append(f"TOTAL: {apply_tax(store.total_cents(), tax_percent)}")
    return "\n".join(lines)
