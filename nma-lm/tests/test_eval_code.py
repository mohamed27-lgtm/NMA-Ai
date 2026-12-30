"""اختبار البرمجة: الأجوبة المرجعية تنجح كلها، والفارغة تفشل، والكود الخطِر محدود. python -m unittest tests/test_eval_code.py"""
import json, os, sys, unittest
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, HERE)
import eval_code as E


class TestEval(unittest.TestCase):
    def setUp(self):
        self.tasks = E.load_tasks()
        self.ref = {r["id"]: r["completion"] for r in map(json.loads, open(os.path.join(HERE, "tests", "coding_ar_ref.jsonl"), encoding="utf-8"))}

    def test_tasks_well_formed(self):
        self.assertGreaterEqual(len(self.tasks), 30); self.assertEqual(len({t["id"] for t in self.tasks}), len(self.tasks))
        for t in self.tasks:
            self.assertTrue(t["prompt"].startswith("def " + t["entry_point"] + "(") and '"""' in t["prompt"], t["id"])
            self.assertRegex(t["prompt"], "[\u0600-\u06FF]")

    def test_reference_passes_all(self):
        r = E.score(self.tasks, self.ref)
        self.assertEqual(r["passed"], len(self.tasks), [x for x in r["tasks"] if not x["pass"]])

    def test_empty_and_wrong_fail(self):
        self.assertEqual(E.score(self.tasks, {})["passed"], 0)
        self.assertEqual(E.score(self.tasks, {t["id"]: "    return None\n" for t in self.tasks})["passed"], 0)

    def test_sandbox_limits(self):
        t = self.tasks[0]
        self.assertEqual(E.run_one(t, "    while True: pass\n", timeout=3), (False, "timeout"))
        ok, err = E.run_one(t, "    x = bytearray(4 << 30)\n    return x\n"); self.assertFalse(ok); self.assertIn("MemoryError", err)

    def test_cut_stops(self):
        self.assertEqual(E.cut("    return 1\n\ndef other():\n    pass"), "    return 1\n")
        self.assertEqual(E.cut("    return 2\nprint(f(1))"), "    return 2")


if __name__ == "__main__":
    unittest.main()
