import unittest
from app import load


class T(unittest.TestCase):
    def test_load(self):
        cfg = load()
        self.assertEqual(cfg["port"], 8080)
        self.assertEqual(cfg["features"], ["search", "export"])


if __name__ == "__main__":
    unittest.main()
