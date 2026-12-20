import unittest

from inventory.models import Item
from inventory.report import summary
from inventory.store import Store


class TestReport(unittest.TestCase):
    def test_summary(self):
        s = Store()
        s.add(Item("b", 100, 2))
        s.add(Item("a", 999, 1))
        s.add(Item("b", 100, 1))
        self.assertEqual(summary(s, 8), "a: 1 x 999 = 999\nb: 3 x 100 = 300\nTOTAL: 1403")
