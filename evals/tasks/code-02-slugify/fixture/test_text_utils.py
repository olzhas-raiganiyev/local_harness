import unittest
from text_utils import slugify


class T(unittest.TestCase):
    def test_example(self):
        self.assertEqual(slugify("  Hello, World_2026! "), "hello-world-2026")

    def test_dashes(self):
        self.assertEqual(slugify("a  --  b"), "a-b")

    def test_already(self):
        self.assertEqual(slugify("Already-slug"), "already-slug")

    def test_empty(self):
        self.assertEqual(slugify(""), "")


if __name__ == "__main__":
    unittest.main()
