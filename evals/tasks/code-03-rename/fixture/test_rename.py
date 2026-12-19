import unittest

import api
import report
import service


class T(unittest.TestCase):
    def test_new_name(self):
        self.assertTrue(hasattr(api, "fetch_data"))
        self.assertFalse(hasattr(api, "getData"))

    def test_service(self):
        self.assertEqual(service.total("x"), 6)

    def test_report(self):
        self.assertEqual(report.describe("db"), "db: 3 items")


if __name__ == "__main__":
    unittest.main()
