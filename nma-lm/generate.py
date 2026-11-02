"""توليد نص من النموذج المدرَّب:  python generate.py --prompt "الحمد لله" --n 200 --temperature 0.8"""
import argparse, os
import numpy as np
import model as M
from train import load

HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
ap.add_argument("--ckpt", default=os.path.join(HERE, "checkpoint.npz")); ap.add_argument("--prompt", default="\n")
ap.add_argument("--n", type=int, default=300); ap.add_argument("--temperature", type=float, default=0.8)
ap.add_argument("--top-k", type=int, default=40); ap.add_argument("--seed", type=int, default=None)
a = ap.parse_args()
p, cfg, tok, step, best = load(a.ckpt)
ids = M.generate(p, cfg, tok.encode(a.prompt), a.n, a.temperature, a.top_k, np.random.default_rng(a.seed))
print(tok.decode(ids))
