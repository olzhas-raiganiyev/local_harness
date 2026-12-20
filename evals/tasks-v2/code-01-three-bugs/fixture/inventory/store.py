from .models import Item


class Store:
    def __init__(self) -> None:
        self._items: dict[str, Item] = {}

    def add(self, item: Item) -> None:
        """Добавить товар; одинаковые имена складываются по количеству."""
        existing = self._items.get(item.name)
        if existing is None:
            self._items[item.name] = Item(item.name, item.price_cents, item.qty)
        else:
            existing.qty = item.qty

    def remove(self, name: str, qty: int) -> None:
        """Списать qty штук; если не хватает — ValueError, остаток не меняется."""
        item = self._items[name]
        item.qty -= qty
        if item.qty == 0:
            del self._items[name]

    def items(self) -> list[Item]:
        return sorted(self._items.values(), key=lambda i: i.name)

    def total_cents(self) -> int:
        return sum(i.total_cents() for i in self._items.values())
