"""تدريب النموذج من الصفر على CPU. أمثلة:
    python train.py --minutes 10
    python train.py --resume --minutes 20          # يكمل من آخر نقطة حفظ
    python train.py --d-model 128 --n-layer 4 --block 128 --minutes 60   # نموذج أكبر
"""
import argparse, json, math, os, time
import numpy as np
import model as M
from tokenizer import CharTokenizer, BPETokenizer, load_tokenizer
import evaluate as EV

HERE = os.path.dirname(os.path.abspath(__file__))


def save(path, p, cfg, tok, step, best):
    np.savez(path, **{"p." + k: v for k, v in p.items()}, cfg=json.dumps(cfg), vocab=tok.to_json(), step=step, best=best)


def load(path):
    z = np.load(path, allow_pickle=False)
    p = {k[2:]: z[k] for k in z.files if k.startswith("p.")}
    return p, json.loads(str(z["cfg"])), load_tokenizer(str(z["vocab"])), int(z["step"]), float(z["best"])


def batch(data, B, T, rng):
    ix = rng.integers(0, len(data) - T - 1, B)
    x = np.stack([data[i:i + T] for i in ix]); y = np.stack([data[i + 1:i + T + 1] for i in ix])
    return x, y


def evaluate(p, cfg, data, B, T, rng, n=8):
    return float(np.mean([M.forward(p, cfg, *batch(data, B, T, rng), keep=False)[1] for _ in range(n)]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", default=os.path.join(HERE, "data", "corpus.txt"))
    ap.add_argument("--out", default=None)
    ap.add_argument("--tokenizer", choices=["char", "bpe"], default="bpe"); ap.add_argument("--vocab", type=int, default=1500)
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--d-model", type=int, default=96); ap.add_argument("--n-layer", type=int, default=3)
    ap.add_argument("--n-head", type=int, default=4); ap.add_argument("--block", type=int, default=96)
    ap.add_argument("--batch", type=int, default=24); ap.add_argument("--lr", type=float, default=3e-3)
    ap.add_argument("--minutes", type=float, default=10); ap.add_argument("--max-steps", type=int, default=10**9)
    ap.add_argument("--eval-every", type=int, default=200); ap.add_argument("--seed", type=int, default=0)
    a = ap.parse_args()

    text = open(a.corpus, encoding="utf-8").read()
    if a.out is None:
        a.out = os.path.join(HERE, "checkpoint.npz" if a.tokenizer == "char" else "checkpoint_bpe.npz")
    if a.resume and os.path.exists(a.out):
        p, cfg, tok, step, best = load(a.out)
        print(f"استئناف من الخطوة {step} (أفضل خسارة تحقق {best:.3f})")
    else:
        tok = CharTokenizer.build(text) if a.tokenizer == "char" else BPETokenizer.train(text, a.vocab)
        cfg = dict(vocab=tok.size, d_model=a.d_model, n_layer=a.n_layer, n_head=a.n_head, block=a.block)
        p, step, best = M.init_params(cfg, a.seed), 0, 1e9
    cut = int(len(text) * 0.98)            # التقسيم بالحروف: مجموعة التحقق نفسها مهما كان المُرمِّز
    train = np.array(tok.encode(text[:cut]), dtype=np.int64); val = np.array(tok.encode(text[cut:]), dtype=np.int64)
    print(f"المفردات {tok.size} | رموز التدريب {len(train):,} ({cut / len(train):.2f} حرف/رمز) | التحقق {len(val):,} | المعاملات {M.n_params(p):,} | {cfg}")
    rng = np.random.default_rng(a.seed + step)
    opt = M.AdamW(p, lr=a.lr)
    T, B = cfg["block"], a.batch
    t0, warm = time.time(), 100
    budget = a.minutes * 60
    last_loss, ema = None, None
    while True:
        elapsed = time.time() - t0
        done = elapsed >= budget or step >= a.max_steps
        if step % a.eval_every == 0 or done:
            vl = evaluate(p, cfg, val, B, T, rng)
            bpc = EV.bits_per_char(p, cfg, val, tok, T, max_windows=48)
            print(f"خطوة {step:6d} | خسارة التدريب {ema if ema else float('nan'):.3f} | خسارة التحقق {vl:.3f} | bits/char {bpc:.3f} | {elapsed/60:.1f} د", flush=True)
            if vl < best:
                best = vl; save(a.out, p, cfg, tok, step, best)
        if done: break
        frac = min(1.0, elapsed / budget)
        lr = a.lr * min(1.0, (step + 1) / warm) * (0.1 + 0.9 * 0.5 * (1 + math.cos(math.pi * frac)))
        x, y = batch(train, B, T, rng)
        _, loss, cache = M.forward(p, cfg, x, y)
        opt.step(p, M.backward(p, cfg, cache), lr=lr)
        ema = loss if ema is None else 0.98 * ema + 0.02 * loss
        step += 1
    print("تم الحفظ في", a.out, "| أفضل خسارة تحقق:", round(best, 3))


if __name__ == "__main__":
    main()
