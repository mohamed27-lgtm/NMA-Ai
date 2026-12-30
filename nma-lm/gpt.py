"""نبراس-LM: نموذج لغوي من الصفر بـ PyTorch، للتدريب على GPU (Kaggle أو Colab).
البنية نفسها المستعملة في النماذج الحديثة المفتوحة، مكتوبة كلها هنا بلا أي نموذج جاهز:
- RMSNorm قبل كل طبقة (Pre-Norm)
- انتباه سببي متعدد الرؤوس مع RoPE (ترميز الموضع بالدوران) وscaled_dot_product_attention
- MLP بتفعيل SwiGLU
- ربط أوزان التضمين بطبقة المخرج، وبلا انحيازات (bias)."""
import math
from dataclasses import dataclass, asdict

import torch
import torch.nn as nn
import torch.nn.functional as F

# أحجام جاهزة: (d_model, n_layer, n_head). المعاملات تقريبية بدون التضمين.
SIZES = {
    "tiny": (128, 4, 4),     # ~0.8M: للاختبار على CPU
    "mini": (384, 6, 6),     # ~11M
    "small": (512, 8, 8),    # ~25M: مناسب لجلسة Kaggle واحدة
    "base": (768, 12, 12),   # ~85M: عدة جلسات
}


@dataclass
class Config:
    vocab: int
    d_model: int = 512
    n_layer: int = 8
    n_head: int = 8
    block: int = 1024
    dropout: float = 0.0
    rope_base: float = 10000.0

    @classmethod
    def sized(cls, name, vocab, block=1024):
        d, l, h = SIZES[name]
        return cls(vocab=vocab, d_model=d, n_layer=l, n_head=h, block=block)

    def to_dict(self):
        return asdict(self)


class RMSNorm(nn.Module):
    def __init__(self, d, eps=1e-6):
        super().__init__()
        self.eps, self.weight = eps, nn.Parameter(torch.ones(d))

    def forward(self, x):
        n = x.float().pow(2).mean(-1, keepdim=True).add(self.eps).rsqrt()
        return (x.float() * n).type_as(x) * self.weight


def rope_tables(block, head_dim, base, device=None):
    inv = 1.0 / (base ** (torch.arange(0, head_dim, 2, device=device).float() / head_dim))
    ang = torch.outer(torch.arange(block, device=device).float(), inv)       # (T, hd/2)
    return ang.cos(), ang.sin()


def apply_rope(x, cos, sin):                    # x: (B, H, T, hd)
    x1, x2 = x[..., 0::2], x[..., 1::2]
    c, s = cos[: x.size(-2)], sin[: x.size(-2)]
    out = torch.stack((x1 * c - x2 * s, x1 * s + x2 * c), dim=-1)
    return out.flatten(-2).type_as(x)


class Attention(nn.Module):
    def __init__(self, cfg):
        super().__init__()
        assert cfg.d_model % cfg.n_head == 0, "d_model يجب أن يقبل القسمة على n_head"
        self.h, self.hd, self.drop = cfg.n_head, cfg.d_model // cfg.n_head, cfg.dropout
        self.qkv = nn.Linear(cfg.d_model, 3 * cfg.d_model, bias=False)
        self.proj = nn.Linear(cfg.d_model, cfg.d_model, bias=False)

    def forward(self, x, cos, sin):
        B, T, D = x.shape
        q, k, v = self.qkv(x).view(B, T, 3, self.h, self.hd).permute(2, 0, 3, 1, 4)
        q, k = apply_rope(q, cos, sin), apply_rope(k, cos, sin)
        y = F.scaled_dot_product_attention(q, k, v, is_causal=True, dropout_p=self.drop if self.training else 0.0)
        return self.proj(y.transpose(1, 2).reshape(B, T, D))


class SwiGLU(nn.Module):
    def __init__(self, cfg):
        super().__init__()
        hid = int(8 * cfg.d_model / 3 / 64 + 0.999) * 64         # ≈ 8/3·d مقرّبًا لمضاعف 64 (أسرع على GPU)
        self.gate = nn.Linear(cfg.d_model, hid, bias=False)
        self.up = nn.Linear(cfg.d_model, hid, bias=False)
        self.down = nn.Linear(hid, cfg.d_model, bias=False)

    def forward(self, x):
        return self.down(F.silu(self.gate(x)) * self.up(x))


class Block(nn.Module):
    def __init__(self, cfg):
        super().__init__()
        self.n1, self.attn, self.n2, self.mlp = RMSNorm(cfg.d_model), Attention(cfg), RMSNorm(cfg.d_model), SwiGLU(cfg)
        self.drop = nn.Dropout(cfg.dropout)

    def forward(self, x, cos, sin):
        x = x + self.drop(self.attn(self.n1(x), cos, sin))
        return x + self.drop(self.mlp(self.n2(x)))


class GPT(nn.Module):
    def __init__(self, cfg: Config):
        super().__init__()
        self.cfg = cfg
        self.tok = nn.Embedding(cfg.vocab, cfg.d_model)
        self.blocks = nn.ModuleList(Block(cfg) for _ in range(cfg.n_layer))
        self.norm = RMSNorm(cfg.d_model)
        self.head = nn.Linear(cfg.d_model, cfg.vocab, bias=False)
        self.head.weight = self.tok.weight                       # ربط الأوزان
        cos, sin = rope_tables(cfg.block, cfg.d_model // cfg.n_head, cfg.rope_base)
        self.register_buffer("cos", cos, persistent=False); self.register_buffer("sin", sin, persistent=False)
        self.apply(self._init)
        for n, p in self.named_parameters():                     # تصغير الإسهام المتراكم في المسارات المتبقية
            if n.endswith("proj.weight") or n.endswith("down.weight"):
                nn.init.normal_(p, 0.0, 0.02 / math.sqrt(2 * cfg.n_layer))

    @staticmethod
    def _init(m):
        if isinstance(m, (nn.Linear, nn.Embedding)):
            nn.init.normal_(m.weight, 0.0, 0.02)

    def n_params(self, embedding=True):
        n = sum(p.numel() for p in self.parameters())
        return n if embedding else n - self.tok.weight.numel()

    def forward(self, idx, targets=None):
        T = idx.size(1)
        assert T <= self.cfg.block, f"السياق {T} أطول من {self.cfg.block}"
        x = self.tok(idx)
        for b in self.blocks:
            x = b(x, self.cos, self.sin)
        logits = self.head(self.norm(x))
        if targets is None:
            return logits, None
        return logits, F.cross_entropy(logits.float().reshape(-1, logits.size(-1)), targets.reshape(-1), ignore_index=-1)

    def optimizer(self, lr, weight_decay=0.1, betas=(0.9, 0.95), fused=None):
        """AdamW: تضاؤل الأوزان على المصفوفات فقط، لا على أوزان RMSNorm."""
        decay = [p for p in self.parameters() if p.dim() >= 2]
        keep = [p for p in self.parameters() if p.dim() < 2]
        groups = [{"params": decay, "weight_decay": weight_decay}, {"params": keep, "weight_decay": 0.0}]
        kw = {"fused": True} if fused else {}
        return torch.optim.AdamW(groups, lr=lr, betas=betas, **kw)

    @torch.no_grad()
    def generate(self, idx, n, temperature=0.8, top_k=50, stop=None):
        """توليد رمزًا رمزًا. stop: رقم رمز نهاية النص (EOS) يوقف التوليد."""
        for _ in range(n):
            logits, _ = self(idx[:, -self.cfg.block:])
            logits = logits[:, -1, :].float()
            if temperature <= 0:
                nxt = logits.argmax(-1, keepdim=True)
            else:
                logits = logits / temperature
                if top_k:
                    v, _ = torch.topk(logits, min(top_k, logits.size(-1)))
                    logits[logits < v[:, [-1]]] = -float("inf")
                nxt = torch.multinomial(F.softmax(logits, -1), 1)
            idx = torch.cat((idx, nxt), 1)
            if stop is not None and bool((nxt == stop).all()):
                break
        return idx
