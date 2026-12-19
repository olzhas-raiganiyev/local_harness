import unittest
from geometry import total_area


class T(unittest.TestCase):
    def test_total(self):
        self.assertEqual(total_area([1, 2]), 15.71)


if __name__ == "__main__":
    unittest.main()
