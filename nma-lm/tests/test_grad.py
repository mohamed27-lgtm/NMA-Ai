"""فحص صحة الانتشار العكسي اليدوي: نقارن التدرجات التحليلية بالتدرجات العددية (فروق مركزية) بدقة float64.
التشغيل: python tests/test_grad.py"""
import os, sys
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import model as M

cfg = dict(vocab=11, d_model=8, n_head=2, n_layer=2, block=6)
p = M.init_params(cfg, seed=1, dtype=np.float64)
rng = np.random.default_rng(2)
for k in p:                                    # أوزان أكبر وغير صفرية ليكون الفحص حساسًا
    p[k] = p[k] + rng.standard_normal(p[k].shape) * 0.1
idx = rng.integers(0, cfg["vocab"], (3, 6)); tg = rng.integers(0, cfg["vocab"], (3, 6))
_, loss, cache = M.forward(p, cfg, idx, tg)
gr = M.backward(p, cfg, cache)

worst, bad = 0.0, []
for k, w in p.items():
    flat = w.reshape(-1)
    for j in rng.choice(flat.size, size=min(6, flat.size), replace=False):
        old = flat[j]; eps = 1e-5
        flat[j] = old + eps; lp = M.forward(p, cfg, idx, tg, keep=False)[1]
        flat[j] = old - eps; lm = M.forward(p, cfg, idx, tg, keep=False)[1]
        flat[j] = old
        num = (lp - lm) / (2 * eps); ana = gr[k].reshape(-1)[j]
        rel = abs(num - ana) / max(1e-8, abs(num) + abs(ana))
        worst = max(worst, rel)
        if rel > 1e-5 and abs(num - ana) > 1e-9: bad.append((k, int(j), num, ana))
print("عدد المعاملات المفحوصة:", sum(min(6, v.size) for v in p.values()), "| أسوأ خطأ نسبي: %.2e" % worst)
if bad:
    print("✘ فروقات:", bad[:5]); sys.exit(1)
print("✔ التدرجات اليدوية تطابق العددية")
