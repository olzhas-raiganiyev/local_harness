#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
cat > test_mathx.py <<'EOF'
import unittest
from mathx import clamp


class T(unittest.TestCase):
    def test_inside(self):
        self.assertEqual(clamp(5, 0, 10), 5)

    def test_bounds(self):
        self.assertEqual(clamp(-1, 0, 10), 0)
        self.assertEqual(clamp(11, 0, 10), 10)

    def test_error(self):
        with self.assertRaises(ValueError):
            clamp(1, 5, 0)


if __name__ == "__main__":
    unittest.main()
EOF
