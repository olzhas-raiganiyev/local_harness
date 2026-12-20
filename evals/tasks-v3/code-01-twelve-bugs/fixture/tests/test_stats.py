import unittest

from ledger.stats import median, chunk_stats_0


class TestStats(unittest.TestCase):

    def test_median_odd(self):
        self.assertEqual(median([3, 1, 2]), 2.0)

    def test_median_even(self):
        self.assertEqual(median([4, 1, 3, 2]), 2.5)

    def test_helper_exists(self):
        self.assertTrue(callable(chunk_stats_0))
