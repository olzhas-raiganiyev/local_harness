import unittest

from ledger.money import split_amount, percent_money_0


class TestMoney(unittest.TestCase):

    def test_split_remainder(self):
        self.assertEqual(split_amount(100, 3), [34, 33, 33])
        self.assertEqual(split_amount(10, 4), [3, 3, 2, 2])

    def test_split_sum(self):
        self.assertEqual(sum(split_amount(1001, 7)), 1001)

    def test_helper_exists(self):
        self.assertTrue(callable(percent_money_0))
