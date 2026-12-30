"""نبراس-LM بـ PyTorch: صحة البنية، والتعلم، والحفظ والاستئناف من أول الخط لآخره. python -m unittest tests/test_torch.py"""
import json, os, sys, tempfile, unittest
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, HERE)
import torch
from gpt import GPT, Config, apply_rope, rope_tables


class TestGPT(unittest.TestCase):
    def cfg(self, **k):
        return Config(**{"vocab": 50, "d_model": 32, "n_layer": 2, "n_head": 4, "block": 16, **k})

    def test_shapes_and_tied_weights(self):
        torch.manual_seed(0); m = GPT(self.cfg()); x = torch.randint(0, 50, (3, 16))
        logits, loss = m(x, torch.randint(0, 50, (3, 16)))
        self.assertEqual(tuple(logits.shape), (3, 16, 50)); self.assertTrue(torch.isfinite(loss))
        self.assertIs(m.head.weight, m.tok.weight)
        self.assertAlmostEqual(loss.item(), torch.log(torch.tensor(50.0)).item(), delta=0.3)     # البداية قريبة من التخمين العشوائي

    def test_causal(self):
        """تغيير رمز مستقبلي لا يغيّر توقعات الماضي."""
        torch.manual_seed(0); m = GPT(self.cfg()).eval(); x = torch.randint(0, 50, (1, 16)); y = x.clone(); y[0, 10:] = (y[0, 10:] + 7) % 50
        a, _ = m(x); b, _ = m(y)
        self.assertTrue(torch.allclose(a[0, :10], b[0, :10], atol=1e-5)); self.assertFalse(torch.allclose(a[0, 10:], b[0, 10:], atol=1e-3))

    def test_rope_relative(self):
        """RoPE: حاصل الضرب q·k يتعلق بالمسافة بين الموضعين فقط."""
        cos, sin = rope_tables(32, 8, 10000.0); q = torch.randn(8); k = torch.randn(8)
        def at(v, p):
            x = torch.zeros(1, 1, 32, 8); x[0, 0, p] = v; return apply_rope(x, cos, sin)[0, 0, p]
        self.assertAlmostEqual((at(q, 3) @ at(k, 1)).item(), (at(q, 12) @ at(k, 10)).item(), places=4)

    def test_learns(self):
        torch.manual_seed(0); m = GPT(self.cfg()); opt = m.optimizer(3e-3)
        seq = torch.arange(16).repeat(4, 1) % 50
        for _ in range(150):
            _, loss = m(seq[:, :-1], seq[:, 1:]); opt.zero_grad(); loss.backward(); opt.step()
        self.assertLess(loss.item(), 0.1)
        out = m.eval().generate(seq[:1, :4], 6, temperature=0)
        self.assertEqual(out[0].tolist(), list(range(10)))

    def test_generate_stops(self):
        m = GPT(self.cfg()).eval()
        with torch.no_grad(): m.head.weight.zero_(); m.tok.weight[7] = 0
        out = m.generate(torch.tensor([[1, 2]]), 20, temperature=0, stop=0)
        self.assertEqual(out.shape[1], 3)


class TestTrainEndToEnd(unittest.TestCase):
    def test_build_train_resume_eval(self):
        import data as D, train_gpu as TG, eval_code as E
        with tempfile.TemporaryDirectory() as d:
            own = os.path.join(d, "own"); os.makedirs(own)
            for i in range(120):
                open(os.path.join(own, f"c{i}.py"), "w").write("".join(f"def add_{i}_{j}(a, b):\n    return a + b + {j}\n\n" for j in range(8)))
                open(os.path.join(own, f"n{i}.md"), "w").write(f"الدرس رقم {i}: البرمجة بلغة بايثون ممتعة ومفيدة، والدوال تجعل الكود مرتبًا. " * 3)
            meta = D.build(os.path.join(d, "data"), [("own", 10**9, D.src_own(0, own))], vocab=400, procs=1)
            self.assertEqual(meta["licenses"][0]["license"], "owner")
            out = os.path.join(d, "run"); common = ["--data", os.path.join(d, "data"), "--out", out, "--size", "tiny", "--block", "64", "--micro", "4",
                                                   "--tokens-per-step", "512", "--max-steps", "60", "--warmup", "5", "--eval-every", "20", "--eval-windows", "8", "--lr", "3e-3", "--device", "cpu"]
            s1 = TG.main(common + ["--max-steps-now", "30"])
            self.assertEqual((s1["step"], s1["stopped"]), (30, "session_steps"))
            seen = []
            s2 = TG.main(common + ["--resume", "--save-every-min", "0"], on_save=seen.append)
            self.assertEqual((s2["step"], s2["stopped"]), (60, "max_steps")); self.assertTrue(seen)
            m = [json.loads(l) for l in open(os.path.join(out, "metrics.jsonl"))]
            bpc = [x["bpc"] for x in m if "bpc" in x]
            self.assertLess(bpc[-1], bpc[0])                                  # تعلّم فعلًا عبر الجلستين
            self.assertAlmostEqual(s2["best_bpc"], min(bpc), places=4)
            comps = E.model_completions(os.path.join(out, "best.pt"), E.load_tasks()[:2], max_new=20, device="cpu")
            self.assertEqual(len(comps), 2)
            open(os.path.join(d, "data", "train.bin"), "ab").write(b"\x01\x00")
            json.dump({**meta, "sha256": {**meta["sha256"], "train.bin": "changed"}}, open(os.path.join(d, "data", "meta.json"), "w"))
            with self.assertRaises(SystemExit): TG.main(common + ["--resume"])  # بيانات تغيّرت دون علم


if __name__ == "__main__":
    unittest.main()
