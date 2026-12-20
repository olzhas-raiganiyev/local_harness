import unittest

from ledger.dates import is_leap, days_in_month, percent_dates_0


class TestDates(unittest.TestCase):

    def test_leap(self):
        self.assertTrue(is_leap(2024))
        self.assertFalse(is_leap(1900))
        self.assertTrue(is_leap(2000))

    def test_february(self):
        self.assertEqual(days_in_month(2000, 2), 29)
        self.assertEqual(days_in_month(2023, 2), 28)

    def test_helper_exists(self):
        self.assertTrue(callable(percent_dates_0))
