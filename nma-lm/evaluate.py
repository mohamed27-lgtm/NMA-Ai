"""تقييم موحّد يصلح للمقارنة بين أي نسختين (حتى لو اختلف المُرمِّز):
  • bits-per-char على آخر 2% من النص (تقسيم بالحروف لا بالرموز، فالمجموعة نفسها لكل النسخ)
  • عيّنات ثابتة من eval/prompts.txt بنفس البذرة، لتقرأها بعينك وتقارنها
    python evaluate.py --ckpt checkpoint_bpe.npz --samples"""
import argparse, math, os
import numpy as np
import model as M

HERE = os.path.dirname(os.path.abspath(__file__))


def val_text(text):
    return text[int(len(text) * 0.98):]


def bits_per_char(p, cfg, data, tok, T, max_windows=96, B=16):
    starts = list(range(0, len(data) - T - 1, T))[:max_windows]
    nll, chars = 0.0, 0
    for i in range(0, len(starts), B):
        ch = starts[i:i + B]
        x = np.stack([data[s:s + T] for s in ch]); y = np.stack([data[s + 1:s + T + 1] for s in ch])
        nll += M.forward(p, cfg, x, y, keep=False)[1] * y.size
        chars += sum(len(tok.decode(r)) for r in y)
    return nll / (chars * math.log(2))


def samples(p, cfg, tok, prompts, n=120, temperature=0.7, seed=1):
    out = []
    for i, pr in enumerate(prompts):
        ids = M.generate(p, cfg, tok.encode(pr), n, temperature, 40, np.random.default_rng(seed + i))
        out.append(tok.decode(ids).replace("\n", " ⏎ "))
    return out


def main():
    from train import load
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", default=os.path.join(HERE, "checkpoint.npz"))
    ap.add_argument("--corpus", default=os.path.join(HERE, "data", "corpus.txt"))
    ap.add_argument("--samples", action="store_true")
    a = ap.parse_args()
    p, cfg, tok, step, best = load(a.ckpt)
    text = open(a.corpus, encoding="utf-8").read()
    data = np.array(tok.encode(val_text(text)), dtype=np.int64)
    bpc = bits_per_char(p, cfg, data, tok, cfg["block"])
    print(f"{os.path.basename(a.ckpt)} | معاملات {M.n_params(p):,} | مفردات {tok.size} | خطوة {step} | bits/char = {bpc:.3f}")
    if a.samples:
        prompts = [l.rstrip("\n") for l in open(os.path.join(HERE, "eval", "prompts.txt"), encoding="utf-8") if l.strip()]
        name = os.path.splitext(os.path.basename(a.ckpt))[0]
        res = samples(p, cfg, tok, prompts)
        path = os.path.join(HERE, "eval", f"samples_{name}.txt")
        open(path, "w", encoding="utf-8").write("\n\n".join(res) + "\n")
        print("العينات في", path)


if __name__ == "__main__":
    main()
