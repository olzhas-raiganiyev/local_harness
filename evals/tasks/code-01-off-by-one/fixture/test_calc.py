import unittest
from calc import sum_range


class T(unittest.TestCase):
    def test_basic(self):
        self.assertEqual(sum_range(1, 3), 6)

    def test_single(self):
        self.assertEqual(sum_range(5, 5), 5)


if __name__ == "__main__":
    unittest.main()
