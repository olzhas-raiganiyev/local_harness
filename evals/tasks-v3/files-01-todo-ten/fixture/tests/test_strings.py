import unittest

from utils.strings import kebab, snake


class TestStrings(unittest.TestCase):
    def test_snake(self):
        self.assertEqual(snake("Hello World"), "hello_world")

    def test_kebab(self):
        self.assertEqual(kebab("Hello World"), "hello-world")
        self.assertEqual(kebab("  Many   Spaces Here "), "many-spaces-here")
