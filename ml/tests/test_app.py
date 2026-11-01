"""اختبارات آلية للخادم والمعالجة.  التشغيل:  python -m unittest discover -s tests -v"""
import os
import sys
import unittest

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "src"))

from preprocess import normalize  # noqa: E402
import app as appmod  # noqa: E402


class PreprocessTests(unittest.TestCase):
    def test_removes_emoji_urls_mentions(self):
        out = normalize("حلو جدا 😍 @user https://t.co/x #رائع")
        self.assertNotIn("😍", out)
        self.assertNotIn("user", out)
        self.assertNotIn("http", out)
        self.assertIn("رايع", out)  # الهمزة على ياء تُوحَّد إلى ياء

    def test_normalizes_letters_and_repeats(self):
        self.assertEqual(normalize("أحلى مدرسة"), "احلي مدرسه")
        self.assertEqual(normalize("حلوووووو"), "حلوو")


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.c = appmod.app.test_client()

    def post(self, payload):
        return self.c.post("/api/predict", json=payload)

    def test_health_and_page(self):
        self.assertEqual(self.c.get("/api/health").status_code, 200)
        self.assertEqual(self.c.get("/").status_code, 200)

    def test_positive_and_negative(self):
        pos = self.post({"text": "الحمدلله ممتاز وشكرا لكم جميعا"}).get_json()
        neg = self.post({"text": "تعبت من هالحياة وكل شي صار صعب"}).get_json()
        self.assertEqual(pos["label"], "positive")
        self.assertEqual(neg["label"], "negative")
        self.assertAlmostEqual(pos["p_positive"] + pos["p_negative"], 1.0, places=3)

    def test_validation(self):
        self.assertEqual(self.post({}).status_code, 400)
        self.assertEqual(self.post({"text": 123}).status_code, 400)
        self.assertEqual(self.post({"text": "ا" * 2001}).status_code, 413)
        self.assertEqual(self.post({"text": "😍😍"}).status_code, 422)

    def test_accuracy_floor(self):
        """حماية من تراجع الجودة: يجب أن يتفوق النموذج بوضوح على خط الأساس."""
        m = self.c.get("/api/metrics").get_json()
        self.assertGreater(m["accuracy"], m["majority_baseline"] + 0.10)


if __name__ == "__main__":
    unittest.main()
