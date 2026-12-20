import unittest

from ledger.paging import page_count, safe_int_paging_0


class TestPaging(unittest.TestCase):

    def test_pages(self):
        self.assertEqual(page_count(0, 10), 0)
        self.assertEqual(page_count(10, 10), 1)
        self.assertEqual(page_count(11, 10), 2)

    def test_helper_exists(self):
        self.assertTrue(callable(safe_int_paging_0))
