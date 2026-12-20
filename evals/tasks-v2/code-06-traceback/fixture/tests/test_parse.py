import unittest

from etl.parse import parse_amount


class TestParse(unittest.TestCase):
    def test_formats(self):
        self.assertEqual(parse_amount("1234.50"), 1234.5)
        self.assertEqual(parse_amount(" 1 234,50 "), 1234.5)
        self.assertEqual(parse_amount("1\u00a0234\u00a0567,25"), 1234567.25)
        self.assertEqual(parse_amount("\u221212,00"), -12.0)
        self.assertEqual(parse_amount("-3.5"), -3.5)

    def test_empty_and_garbage(self):
        self.assertIsNone(parse_amount(""))
        self.assertIsNone(parse_amount("   "))
        self.assertIsNone(parse_amount("n/a"))
