import unittest

from ledger.kvparse import parse_kv, normalize_code_kvparse_0


class TestKvparse(unittest.TestCase):

    def test_kv(self):
        self.assertEqual(parse_kv("a=1; b=2"), {"a": "1", "b": "2"})
        self.assertEqual(parse_kv("url=x?y=1; z=3"), {"url": "x?y=1", "z": "3"})

    def test_helper_exists(self):
        self.assertTrue(callable(normalize_code_kvparse_0))
