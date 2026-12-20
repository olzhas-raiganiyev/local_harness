import json
import unittest
from pathlib import Path

from legacy import billing

CASES = json.loads((Path(__file__).parent / "expected.json").read_text())


class TestBilling(unittest.TestCase):
    def test_rules(self):
        for name, cases in CASES.items():
            fn = getattr(billing, name)
            for amount, want in cases:
                with self.subTest(rule=name, amount=amount):
                    self.assertEqual(fn(amount), want)

    def test_apply(self):
        self.assertEqual(billing.apply([1, 2], 10**6), billing.rule_0001(10**6) + billing.rule_0002(10**6))
