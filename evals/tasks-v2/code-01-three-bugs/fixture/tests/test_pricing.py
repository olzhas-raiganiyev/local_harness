import unittest

from inventory.pricing import apply_discount, apply_tax


class TestPricing(unittest.TestCase):
    def test_discount(self):
        self.assertEqual(apply_discount(1000, 15), 850)
        self.assertEqual(apply_discount(999, 10), 900)

    def test_tax_rounding(self):
        self.assertEqual(apply_tax(999, 8), 1079)
        self.assertEqual(apply_tax(1000, 8), 1080)
        self.assertIsInstance(apply_tax(1000, 8), int)
