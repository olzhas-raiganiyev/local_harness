import unittest

from ledger.tax import rate_for, top_n_tax_0


class TestTax(unittest.TestCase):

    def test_thresholds(self):
        self.assertEqual(rate_for(9_999), 0)
        self.assertEqual(rate_for(10_000), 10)
        self.assertEqual(rate_for(50_000), 20)
        self.assertEqual(rate_for(70_000), 20)

    def test_helper_exists(self):
        self.assertTrue(callable(top_n_tax_0))
