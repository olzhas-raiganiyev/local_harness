from dataclasses import dataclass


@dataclass
class Item:
    name: str
    price_cents: int
    qty: int

    def total_cents(self) -> int:
        return self.price_cents * self.qty
