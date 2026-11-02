"""نموذج لغوي (GPT صغير) مكتوب من الصفر بـ numpy فقط: تمرير أمامي + انتشار عكسي يدوي + AdamW.
لا PyTorch ولا أي مكتبة ذكاء اصطناعي، لذلك ترى كل خطوة بعينك. البنية نفسها بنية النماذج الكبرى
(Pre-LN Transformer مع انتباه سببي متعدد الرؤوس وMLP بتفعيل GELU وربط أوزان التضمين بالمخرج)."""
import numpy as np

C_GELU = np.sqrt(2.0 / np.pi)


def init_params(cfg, seed=0, dtype=np.float32):
    V, D, L, T = cfg["vocab"], cfg["d_model"], cfg["n_layer"], cfg["block"]
    rng = np.random.default_rng(seed)
    n = lambda *s, std=0.02: (rng.standard_normal(s) * std).astype(dtype)
    z = lambda *s: np.zeros(s, dtype)
    o = lambda *s: np.ones(s, dtype)
    p = {"tok": n(V, D), "pos": n(T, D), "lnf_g": o(D), "lnf_b": z(D)}
    proj_std = 0.02 / np.sqrt(2 * L)          # تصغير الإسهام المتراكم في المسارات المتبقية
    for i in range(L):
        k = f"b{i}."
        p[k + "ln1_g"], p[k + "ln1_b"] = o(D), z(D)
        p[k + "wqkv"], p[k + "bqkv"] = n(D, 3 * D), z(3 * D)
        p[k + "wo"], p[k + "bo"] = n(D, D, std=proj_std), z(D)
        p[k + "ln2_g"], p[k + "ln2_b"] = o(D), z(D)
        p[k + "w1"], p[k + "b1"] = n(D, 4 * D), z(4 * D)
        p[k + "w2"], p[k + "b2"] = n(4 * D, D, std=proj_std), z(D)
    return p


def n_params(p):
    return int(sum(v.size for v in p.values()))


def ln_fwd(x, g, b, eps=1e-5):
    mu = x.mean(-1, keepdims=True)
    var = x.var(-1, keepdims=True)
    inv = 1.0 / np.sqrt(var + eps)
    xh = (x - mu) * inv
    return xh * g + b, (xh, inv, g)


def ln_bwd(dy, cache):
    xh, inv, g = cache
    dxh = dy * g
    dx = inv * (dxh - dxh.mean(-1, keepdims=True) - xh * (dxh * xh).mean(-1, keepdims=True))
    return dx, (dy * xh).reshape(-1, xh.shape[-1]).sum(0), dy.reshape(-1, xh.shape[-1]).sum(0)


def gelu(x):
    t = np.tanh(C_GELU * (x + 0.044715 * x ** 3))
    return 0.5 * x * (1 + t), t


def gelu_bwd(dy, x, t):
    return dy * (0.5 * (1 + t) + 0.5 * x * (1 - t * t) * C_GELU * (1 + 3 * 0.044715 * x * x))


def softmax(x):
    x = x - x.max(-1, keepdims=True)
    e = np.exp(x)
    return e / e.sum(-1, keepdims=True)


def split_heads(x, H):
    B, T, D = x.shape
    return x.reshape(B, T, H, D // H).transpose(0, 2, 1, 3)


def merge_heads(x):
    B, H, T, dh = x.shape
    return x.transpose(0, 2, 1, 3).reshape(B, T, H * dh)


def forward(p, cfg, idx, targets=None, keep=True):
    """idx: (B,T) أعداد صحيحة. يرجع (logits, loss, cache). إن لم تُعطَ targets يكون loss=None."""
    B, T = idx.shape
    D, H, L = cfg["d_model"], cfg["n_head"], cfg["n_layer"]
    x = p["tok"][idx] + p["pos"][:T]
    mask = np.triu(np.ones((T, T), dtype=bool), 1)
    caches = []
    for i in range(L):
        k = f"b{i}."
        h1, c1 = ln_fwd(x, p[k + "ln1_g"], p[k + "ln1_b"])
        qkv = h1 @ p[k + "wqkv"] + p[k + "bqkv"]
        q, kk, v = (split_heads(t, H) for t in np.split(qkv, 3, axis=-1))
        s = q @ kk.transpose(0, 1, 3, 2) / np.sqrt(D // H)
        s = np.where(mask, -1e9, s)
        pr = softmax(s)
        o = merge_heads(pr @ v)
        x_mid = x + o @ p[k + "wo"] + p[k + "bo"]
        h2, c2 = ln_fwd(x_mid, p[k + "ln2_g"], p[k + "ln2_b"])
        f1 = h2 @ p[k + "w1"] + p[k + "b1"]
        g, tg = gelu(f1)
        x_new = x_mid + g @ p[k + "w2"] + p[k + "b2"]
        if keep:
            caches.append((h1, c1, q, kk, v, pr, o, h2, c2, f1, tg, g))
        x = x_new
    hf, cf = ln_fwd(x, p["lnf_g"], p["lnf_b"])
    logits = hf @ p["tok"].T
    loss = None
    if targets is not None:
        pr_out = softmax(logits)
        loss = float(-np.log(pr_out[np.arange(B)[:, None], np.arange(T)[None, :], targets] + 1e-12).mean())
    return logits, loss, (idx, targets, caches, hf, cf, logits) if keep else None


def backward(p, cfg, cache):
    idx, targets, caches, hf, cf, logits = cache
    B, T = idx.shape
    D, H, L = cfg["d_model"], cfg["n_head"], cfg["n_layer"]
    gr = {k: np.zeros_like(v) for k, v in p.items()}
    dl = softmax(logits)
    dl[np.arange(B)[:, None], np.arange(T)[None, :], targets] -= 1
    dl /= B * T
    gr["tok"] += dl.reshape(-1, dl.shape[-1]).T @ hf.reshape(-1, D)
    dx, gr["lnf_g"], gr["lnf_b"] = ln_bwd(dl @ p["tok"], cf)
    for i in reversed(range(L)):
        k = f"b{i}."
        h1, c1, q, kk, v, pr, o, h2, c2, f1, tg, g = caches[i]
        # MLP
        gr[k + "w2"] = g.reshape(-1, 4 * D).T @ dx.reshape(-1, D)
        gr[k + "b2"] = dx.reshape(-1, D).sum(0)
        df1 = gelu_bwd(dx @ p[k + "w2"].T, f1, tg)
        gr[k + "w1"] = h2.reshape(-1, D).T @ df1.reshape(-1, 4 * D)
        gr[k + "b1"] = df1.reshape(-1, 4 * D).sum(0)
        dh2 = df1 @ p[k + "w1"].T
        dxl, gr[k + "ln2_g"], gr[k + "ln2_b"] = ln_bwd(dh2, c2)
        dx = dx + dxl
        # الانتباه
        gr[k + "wo"] = o.reshape(-1, D).T @ dx.reshape(-1, D)
        gr[k + "bo"] = dx.reshape(-1, D).sum(0)
        do = split_heads(dx @ p[k + "wo"].T, H)
        dpr = do @ v.transpose(0, 1, 3, 2)
        dv = pr.transpose(0, 1, 3, 2) @ do
        ds = pr * (dpr - (dpr * pr).sum(-1, keepdims=True)) / np.sqrt(D // H)
        dq = ds @ kk
        dk = ds.transpose(0, 1, 3, 2) @ q
        dqkv = np.concatenate([merge_heads(dq), merge_heads(dk), merge_heads(dv)], axis=-1)
        gr[k + "wqkv"] = h1.reshape(-1, D).T @ dqkv.reshape(-1, 3 * D)
        gr[k + "bqkv"] = dqkv.reshape(-1, 3 * D).sum(0)
        dxl, gr[k + "ln1_g"], gr[k + "ln1_b"] = ln_bwd(dqkv @ p[k + "wqkv"].T, c1)
        dx = dx + dxl
    np.add.at(gr["tok"], idx, dx)
    gr["pos"][:T] += dx.sum(0)
    return gr


class AdamW:
    def __init__(self, params, lr=3e-3, betas=(0.9, 0.99), eps=1e-8, wd=0.01):
        self.lr, self.b1, self.b2, self.eps, self.wd, self.t = lr, betas[0], betas[1], eps, wd, 0
        self.m = {k: np.zeros_like(v) for k, v in params.items()}
        self.v = {k: np.zeros_like(v) for k, v in params.items()}

    def step(self, params, grads, lr=None, clip=1.0):
        lr = self.lr if lr is None else lr
        norm = np.sqrt(sum(float((g.astype(np.float64) ** 2).sum()) for g in grads.values()))
        scale = min(1.0, clip / (norm + 1e-9))
        self.t += 1
        c1, c2 = 1 - self.b1 ** self.t, 1 - self.b2 ** self.t
        for k, w in params.items():
            g = grads[k] * scale
            self.m[k] = self.b1 * self.m[k] + (1 - self.b1) * g
            self.v[k] = self.b2 * self.v[k] + (1 - self.b2) * g * g
            upd = (self.m[k] / c1) / (np.sqrt(self.v[k] / c2) + self.eps)
            if w.ndim >= 2 and k not in ("pos",):
                upd = upd + self.wd * w            # لا نطبّق الانحلال على LayerNorm والانحيازات
            w -= lr * upd
        return norm


def generate(p, cfg, ids, n_new, temperature=0.8, top_k=40, rng=None):
    rng = rng or np.random.default_rng()
    ids = list(ids)
    for _ in range(n_new):
        ctx = np.array([ids[-cfg["block"]:]])
        logits = forward(p, cfg, ctx, keep=False)[0][0, -1].astype(np.float64)
        if temperature <= 0:
            ids.append(int(logits.argmax())); continue
        logits = logits / temperature
        if top_k and top_k < len(logits):
            cut = np.partition(logits, -top_k)[-top_k]
            logits = np.where(logits < cut, -1e9, logits)
        pr = softmax(logits)
        ids.append(int(rng.choice(len(pr), p=pr / pr.sum())))
    return ids
