import unittest

from ledger.retry import backoff, group_by_retry_0


class TestRetry(unittest.TestCase):

    def test_backoff(self):
        self.assertEqual(backoff(1), 100)
        self.assertEqual(backoff(3), 400)
        self.assertEqual(backoff(10), 5_000)

    def test_helper_exists(self):
        self.assertTrue(callable(group_by_retry_0))
