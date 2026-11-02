"""اختبارات سلوك النموذج:  python -m unittest discover -s tests -v   (من مجلد nma-lm)"""
import os, sys, tempfile, unittest
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import model as M
import train as TR
from tokenizer import CharTokenizer

CFG = dict(vocab=12, d_model=16, n_head=2, n_layer=2, block=8)


class T(unittest.TestCase):
    def test_causal_future_tokens_do_not_change_past_logits(self):
        p = M.init_params(CFG, 3, np.float64)
        a = np.array([[1, 2, 3, 4, 5, 6, 7, 8]]); b = a.copy(); b[0, 5:] = [9, 9, 9]
        la = M.forward(p, CFG, a, keep=False)[0]; lb = M.forward(p, CFG, b, keep=False)[0]
        self.assertTrue(np.allclose(la[:, :5], lb[:, :5], atol=1e-9))
        self.assertFalse(np.allclose(la[:, 5:], lb[:, 5:]))

    def test_initial_loss_is_about_log_vocab(self):
        p = M.init_params(CFG, 4)
        r = np.random.default_rng(0)
        x, y = r.integers(0, 12, (16, 8)), r.integers(0, 12, (16, 8))   # أهداف مستقلة عن المدخلات
        loss = M.forward(p, CFG, x, y, keep=False)[1]
        self.assertAlmostEqual(loss, np.log(12), delta=0.1)

    def test_can_overfit_a_tiny_pattern(self):
        p = M.init_params(CFG, 5); opt = M.AdamW(p, lr=1e-2)
        seq = np.tile(np.arange(1, 9), 3)[:17]
        x, y = seq[None, :8].repeat(4, 0), seq[None, 1:9].repeat(4, 0)
        first = None
        for i in range(250):
            _, loss, c = M.forward(p, CFG, x, y)
            first = first or loss
            opt.step(p, M.backward(p, CFG, c))
        self.assertLess(loss, 0.1 * first)
        out = M.generate(p, CFG, [1, 2, 3], 5, temperature=0)
        self.assertEqual(out, [1, 2, 3, 4, 5, 6, 7, 8])

    def test_tokenizer_roundtrip_and_unknown(self):
        tok = CharTokenizer.build("مرحبا بالعالم " * 5, min_count=1)
        s = "مرحبا"
        self.assertEqual(tok.decode(tok.encode(s)), s)
        self.assertEqual(tok.encode("☃")[0], 0)
        self.assertEqual(CharTokenizer.from_json(tok.to_json()).chars, tok.chars)

    def test_checkpoint_roundtrip_gives_same_logits(self):
        p = M.init_params(CFG, 6); tok = CharTokenizer(["�"] + list("abcdefghijk"))
        path = os.path.join(tempfile.mkdtemp(), "c.npz")
        TR.save(path, p, CFG, tok, 7, 1.5)
        q, cfg, tok2, step, best = TR.load(path)
        x = np.array([[1, 2, 3, 4]])
        self.assertTrue(np.array_equal(M.forward(p, CFG, x, keep=False)[0], M.forward(q, cfg, x, keep=False)[0]))
        self.assertEqual((step, best, tok2.chars), (7, 1.5, tok.chars))


if __name__ == "__main__":
    unittest.main()
