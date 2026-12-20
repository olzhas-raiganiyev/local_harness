import contextlib
import io
import unittest

from stats.cli import main


class TestText(unittest.TestCase):
    def test_text(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = main(["sample.txt"])
        self.assertEqual(code, 0)
        self.assertTrue(out.getvalue().startswith("count: 6\nmean: 18.0\nmedian: 15.5\n"))
