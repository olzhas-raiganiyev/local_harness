import contextlib
import io
import json
import os
import tempfile
import unittest

from stats.cli import main


def run(args):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            code = main(args)
        except SystemExit as e:
            code = e.code
    return code, out.getvalue(), err.getvalue()


class TestJson(unittest.TestCase):
    def test_json(self):
        code, out, _ = run(["sample.txt", "--format", "json"])
        self.assertEqual(code, 0)
        self.assertEqual(out.count("\n"), 1)
        self.assertEqual(list(json.loads(out)), ["count", "mean", "median", "stdev"])
        self.assertEqual(json.loads(out), {"count": 6, "mean": 18.0, "median": 15.5, "stdev": 13.491})

    def test_empty(self):
        for fmt in ("json", "text"):
            with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
                f.write("# nothing\n\n")
            try:
                code, out, err = run([f.name, "--format", fmt])
            finally:
                os.unlink(f.name)
            self.assertEqual(code, 2)
            self.assertEqual(out, "")
            self.assertIn("no data", err)
