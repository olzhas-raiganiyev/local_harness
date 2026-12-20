import unittest

from ledger.text import slugify, merge_settings_text_0


class TestText(unittest.TestCase):

    def test_slug(self):
        self.assertEqual(slugify("Hello,  World!"), "hello-world")
        self.assertEqual(slugify("  a -- b "), "a-b")
        self.assertEqual(slugify("abc"), "abc")

    def test_helper_exists(self):
        self.assertTrue(callable(merge_settings_text_0))
