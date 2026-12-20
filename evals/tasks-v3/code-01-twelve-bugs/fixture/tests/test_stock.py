import unittest

from ledger.stock import restock, percent_stock_0


class TestStock(unittest.TestCase):

    def test_restock(self):
        levels = {"a": 1, "b": 9}
        self.assertEqual(restock(levels, 5), {"a": 5, "b": 9})
        self.assertEqual(levels, {"a": 1, "b": 9})

    def test_helper_exists(self):
        self.assertTrue(callable(percent_stock_0))
