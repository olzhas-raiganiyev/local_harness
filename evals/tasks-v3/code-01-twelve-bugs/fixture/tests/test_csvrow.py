import unittest

from ledger.csvrow import to_row, top_n_csvrow_0


class TestCsvrow(unittest.TestCase):

    def test_quoting(self):
        self.assertEqual(to_row(["a,b", 1, None]), '"a,b",1,')
        self.assertEqual(to_row(['say "hi"']), '"say ""hi"""')
        self.assertEqual(to_row(["x"]), "x")

    def test_helper_exists(self):
        self.assertTrue(callable(top_n_csvrow_0))
