import unittest

from ledger.luhn import luhn_valid, normalize_code_luhn_0


class TestLuhn(unittest.TestCase):

    def test_luhn(self):
        self.assertTrue(luhn_valid("4539 1488 0343 6467"))
        self.assertTrue(luhn_valid("79927398713"))
        self.assertFalse(luhn_valid("4539 1488 0343 6468"))

    def test_helper_exists(self):
        self.assertTrue(callable(normalize_code_luhn_0))
