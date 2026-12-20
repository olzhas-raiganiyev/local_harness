import unittest

from inventory.models import Item
from inventory.store import Store


class TestStore(unittest.TestCase):
    def test_add_merges(self):
        s = Store()
        s.add(Item("apple", 50, 3))
        s.add(Item("apple", 50, 2))
        self.assertEqual(s.items()[0].qty, 5)

    def test_add_does_not_alias(self):
        it = Item("pear", 70, 1)
        s = Store()
        s.add(it)
        s.add(Item("pear", 70, 1))
        self.assertEqual(it.qty, 1)

    def test_remove(self):
        s = Store()
        s.add(Item("apple", 50, 3))
        s.remove("apple", 2)
        self.assertEqual(s.items()[0].qty, 1)
        s.remove("apple", 1)
        self.assertEqual(s.items(), [])

    def test_remove_too_many(self):
        s = Store()
        s.add(Item("apple", 50, 3))
        with self.assertRaises(ValueError):
            s.remove("apple", 5)
        self.assertEqual(s.items()[0].qty, 3)
