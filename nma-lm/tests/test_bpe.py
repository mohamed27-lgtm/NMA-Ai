"""اختبارات BPE من الصفر:  python -m unittest discover -s tests -v"""
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from tokenizer import BPETokenizer, CharTokenizer, load_tokenizer, pretokenize, UNK_CH

TEXT = ("السلام عليكم ورحمة الله وبركاته\nالحمد لله رب العالمين\n" * 40) + "hello world 123 !\n" * 10


class T(unittest.TestCase):
    def setUp(self):
        self.tok = BPETokenizer.train(TEXT, vocab_size=120, min_count=1)

    def test_pretokenize_covers_text_exactly(self):
        for s in ["a b", "a  b", " a", "a\n\nb", "  ", "", "مرحبا بك\tيا صديقي", "x \n y"]:
            self.assertEqual("".join(pretokenize(s)), s)

    def test_roundtrip_is_exact_for_known_chars(self):
        for s in ["السلام عليكم", "الحمد لله رب العالمين\n", "hello  world", "", " ", "\n\n"]:
            self.assertEqual(self.tok.decode(self.tok.encode(s)), s)

    def test_unknown_chars_become_single_unk(self):
        ids = self.tok.encode("مرحبا ☃ x")
        self.assertIn(0, ids)
        self.assertEqual(self.tok.decode(self.tok.encode("☃")), UNK_CH)

    def test_merges_shorten_common_words(self):
        word = "الحمد"
        self.assertLess(len(self.tok.encode(word)), len(word))
        self.assertLess(len(self.tok.encode(TEXT)), len(TEXT) / 1.5)

    def test_vocab_size_respected_and_ids_in_range(self):
        self.assertLessEqual(self.tok.size, 120)
        ids = self.tok.encode(TEXT + "☃")
        self.assertTrue(all(0 <= i < self.tok.size for i in ids))

    def test_training_is_deterministic_and_json_roundtrips(self):
        t2 = BPETokenizer.train(TEXT, vocab_size=120, min_count=1)
        self.assertEqual(self.tok.merges, t2.merges)
        t3 = load_tokenizer(self.tok.to_json())
        self.assertIsInstance(t3, BPETokenizer)
        self.assertEqual(t3.encode(TEXT), self.tok.encode(TEXT))

    def test_old_char_tokenizers_still_load(self):
        c = CharTokenizer.build("abcabc", min_count=1)
        self.assertEqual(load_tokenizer(c.to_json()).chars, c.chars)

    def test_greedy_uses_lowest_rank_merge_first(self):
        tok = BPETokenizer(["a", "b", "c"], [("a", "b"), ("ab", "c"), ("b", "c")])
        self.assertEqual(tok.decode(tok.encode("abc")), "abc")
        self.assertEqual(len(tok.encode("abc")), 1)     # ab ثم abc، لا a+bc


if __name__ == "__main__":
    unittest.main()
