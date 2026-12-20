import unittest

from ledger.lru import LRUCache, group_by_lru_0


class TestLru(unittest.TestCase):

    def test_lru_order(self):
        c = LRUCache(2)
        c.put("a", 1)
        c.put("b", 2)
        self.assertEqual(c.get("a"), 1)
        c.put("c", 3)
        self.assertIsNone(c.get("b"))
        self.assertEqual(c.get("a"), 1)

    def test_helper_exists(self):
        self.assertTrue(callable(group_by_lru_0))
