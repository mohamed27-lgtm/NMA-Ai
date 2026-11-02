"""اختبارات خط معالجة البيانات."""
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import prepare as P


def run(lines, **kw):
    seen, near, drop = set(), set(), dict(raw=0, short_or_foreign=0, too_long=0, exact_dup=0, spam=0, near_dup=0)
    kept = [t for t in (P.clean(l) for l in lines) if P.keep_line(t, seen, near, drop, **kw)]
    return kept, drop


class T(unittest.TestCase):
    def test_clean_removes_urls_mentions_emoji_tashkeel_and_repeats(self):
        s = P.clean("@ahmed شوف https://x.co/a الحمدُ لله 😍😍 جمييييييل جدا")
        self.assertNotIn("http", s); self.assertNotIn("@", s); self.assertNotIn("😍", s); self.assertNotIn("ُ", s)
        self.assertIn("جميييل", s); self.assertNotIn("جمييييل", s); self.assertEqual(s, " ".join(s.split()))

    def test_exact_and_near_duplicates_dropped(self):
        a = "الحياة جميلة عندما نعيش بسلام مع أنفسنا ومع من حولنا"
        kept, drop = run([a, a, "RT " + a, a + " #هاشتاق", "كلام مختلف تماما عن موضوع آخر في الحياة اليومية"])
        self.assertEqual(len(kept), 2)
        self.assertEqual(drop["exact_dup"], 1); self.assertGreaterEqual(drop["near_dup"], 1)

    def test_hashtag_spam_short_foreign_and_long_lines_dropped(self):
        kept, drop = run(["#a #b #c #d نص عربي طويل بما يكفي للاختبار هنا", "hello this is a long english sentence only", "قصير", " ".join(["كلمة"] * 120)])
        self.assertEqual(kept, [])
        self.assertEqual((drop["spam"], drop["short_or_foreign"], drop["too_long"]), (1, 2, 1))

    def test_normal_line_is_kept(self):
        kept, _ = run(["اللهم اجعل هذا اليوم خيرا لنا ولكم ولجميع المسلمين"])
        self.assertEqual(len(kept), 1)


if __name__ == "__main__":
    unittest.main()
