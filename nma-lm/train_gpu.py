"""تدريب نبراس-LM على GPU (أو CPU للتجربة). يكمل من حيث توقف، ويتوقف وحده قبل نهاية وقت الجلسة.

    python train_gpu.py --data data/v1 --out runs/small --size small --hours 8
    python train_gpu.py --data data/v1 --out runs/small --resume --hours 8      # الجلسة التالية

المقياس الرئيسي bits/char على مجموعة تحقق ثابتة (أقل = أفضل)، فتبقى المقارنة عادلة حتى لو تغيّر المُرمِّز.
السجل في out/metrics.jsonl، وأفضل نموذج في out/best.pt، والحالة الكاملة للاستئناف في out/last.pt."""
import argparse, json, math, os, random, sys, time

import numpy as np
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from gpt import GPT, Config, SIZES  # noqa: E402


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def atomic_save(obj, path):
    tmp = path + ".tmp"
    torch.save(obj, tmp); os.replace(tmp, path)


class Data:
    def __init__(self, d):
        self.meta = json.load(open(os.path.join(d, "meta.json"), encoding="utf-8"))
        self.tok_json = open(os.path.join(d, "tokenizer.json"), encoding="utf-8").read()
        self.train = np.memmap(os.path.join(d, "train.bin"), dtype=np.uint16, mode="r")
        self.val = np.memmap(os.path.join(d, "val.bin"), dtype=np.uint16, mode="r")
        self.cpt = self.meta["val_chars"] / max(1, self.meta["val_tokens"])       # حروف لكل رمز في التحقق

    def batch(self, B, T, rng, device):
        hi = len(self.train) - T - 1
        if hi <= 0: raise SystemExit(f"بيانات التدريب ({len(self.train)} رمز) أقصر من السياق {T}")
        ix = rng.integers(0, hi, B)
        x = torch.from_numpy(np.stack([self.train[i:i + T] for i in ix]).astype(np.int64))
        y = torch.from_numpy(np.stack([self.train[i + 1:i + T + 1] for i in ix]).astype(np.int64))
        if device.type == "cuda": return x.pin_memory().to(device, non_blocking=True), y.pin_memory().to(device, non_blocking=True)
        return x.to(device), y.to(device)

    def val_windows(self, T, n):
        """نوافذ ثابتة موزعة على كل مجموعة التحقق: نفس النوافذ في كل تقييم وكل جلسة."""
        T = min(T, len(self.val) - 1)
        starts = np.linspace(0, len(self.val) - T - 1, num=max(1, n)).astype(np.int64)
        return T, sorted(set(starts.tolist()))


@torch.no_grad()
def evaluate(model, data, T, n, B, device, ctx):
    model.eval()
    T, starts = data.val_windows(T, n)
    tot, cnt = 0.0, 0
    for i in range(0, len(starts), B):
        s = starts[i:i + B]
        x = torch.from_numpy(np.stack([data.val[j:j + T] for j in s]).astype(np.int64)).to(device)
        y = torch.from_numpy(np.stack([data.val[j + 1:j + T + 1] for j in s]).astype(np.int64)).to(device)
        with ctx:
            _, loss = model(x, y)
        tot += loss.item() * len(s); cnt += len(s)
    model.train()
    loss = tot / cnt
    return loss, loss / math.log(2) / data.cpt


def lr_at(step, max_steps, warmup, lr, min_ratio):
    if step < warmup: return lr * (step + 1) / warmup
    p = min(1.0, (step - warmup) / max(1, max_steps - warmup))
    return lr * (min_ratio + (1 - min_ratio) * 0.5 * (1 + math.cos(math.pi * p)))


def main(argv=None, on_save=None):
    """on_save(path): يُستدعى بعد كل حفظ دوري لنقطة الاستئناف (لرفعها إلى الخزنة مثلًا)."""
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--size", choices=list(SIZES), default="small"); ap.add_argument("--block", type=int, default=1024)
    ap.add_argument("--micro", type=int, default=16, help="سلاسل في كل تمرير")
    ap.add_argument("--tokens-per-step", type=int, default=262144, help="حجم الدفعة الكلي بالرموز (يحدد تراكم التدرجات)")
    ap.add_argument("--lr", type=float, default=6e-4); ap.add_argument("--min-lr-ratio", type=float, default=0.1)
    ap.add_argument("--warmup", type=int, default=500); ap.add_argument("--max-steps", type=int, default=0, help="0 = حسب قاعدة 20 رمزًا لكل معامل")
    ap.add_argument("--hours", type=float, default=8.0); ap.add_argument("--margin-min", type=float, default=12)
    ap.add_argument("--eval-every", type=int, default=250); ap.add_argument("--eval-windows", type=int, default=128)
    ap.add_argument("--save-every-min", type=float, default=30); ap.add_argument("--resume", action="store_true")
    ap.add_argument("--allow-new-data", action="store_true"); ap.add_argument("--compile", action="store_true")
    ap.add_argument("--dropout", type=float, default=0.0); ap.add_argument("--seed", type=int, default=1337)
    ap.add_argument("--device", default="auto"); ap.add_argument("--max-steps-now", type=int, default=0, help="للاختبار: حد خطوات هذه الجلسة")
    a = ap.parse_args(argv)

    os.makedirs(a.out, exist_ok=True)
    dev = torch.device("cuda" if a.device == "auto" and torch.cuda.is_available() else ("cpu" if a.device == "auto" else a.device))
    data = Data(a.data)
    last, best_path = os.path.join(a.out, "last.pt"), os.path.join(a.out, "best.pt")
    state = None
    if a.resume and os.path.exists(last):
        state = torch.load(last, map_location="cpu", weights_only=False)
        if state["data_sha"] != data.meta["sha256"]["train.bin"] and not a.allow_new_data:
            raise SystemExit("بيانات التدريب تغيّرت منذ آخر جلسة. أضف --allow-new-data إن كان هذا مقصودًا.")
        cfg, tc = Config(**state["cfg"]), state["train_cfg"]
        log(f"استئناف من الخطوة {state['step']} (أفضل bits/char {state['best']:.4f})")
    else:
        cfg = Config.sized(a.size, data.meta["vocab"], a.block); cfg.dropout = a.dropout
        tc = {k: getattr(a, k) for k in ("micro", "tokens_per_step", "lr", "min_lr_ratio", "warmup", "seed")}
    if cfg.vocab != data.meta["vocab"]: raise SystemExit("حجم المفردات في البيانات لا يطابق النموذج")

    torch.manual_seed(tc["seed"]); rng = np.random.default_rng(tc["seed"] + (state["step"] if state else 0))
    model = GPT(cfg).to(dev)
    accum = max(1, tc["tokens_per_step"] // (tc["micro"] * cfg.block))
    max_steps = state["max_steps"] if state else (a.max_steps or max(1000, math.ceil(20 * model.n_params() / (accum * tc["micro"] * cfg.block))))
    cuda = dev.type == "cuda"
    amp = torch.bfloat16 if cuda and torch.cuda.is_bf16_supported() else (torch.float16 if cuda else None)
    ctx = torch.autocast(device_type="cuda", dtype=amp) if amp else torch.autocast(device_type="cpu", enabled=False)
    scaler = torch.amp.GradScaler("cuda", enabled=(amp == torch.float16))
    opt = model.optimizer(tc["lr"], fused=cuda)
    step, best, spent = 0, float("inf"), 0.0
    if state:
        model.load_state_dict(state["model"]); opt.load_state_dict(state["optim"])
        if state.get("scaler"): scaler.load_state_dict(state["scaler"])
        step, best, spent = state["step"], state["best"], state.get("seconds", 0.0)
    run = torch.compile(model) if a.compile else model
    if cuda: torch.backends.cuda.matmul.allow_tf32 = True; torch.backends.cudnn.allow_tf32 = True
    tok_step = accum * tc["micro"] * cfg.block
    log(f"الجهاز {dev} ({torch.cuda.get_device_name(0) if cuda else 'CPU'}) | دقة {amp or 'fp32'} | المعاملات {model.n_params():,} "
        f"| {tok_step:,} رمز/خطوة × {max_steps:,} خطوة = {tok_step * max_steps / 1e9:.2f}B رمز | البيانات {len(data.train):,} رمز ({tok_step * max_steps / max(1, len(data.train)):.1f} دورة)")
    json.dump({"cfg": cfg.to_dict(), "train_cfg": tc, "max_steps": max_steps, "accum": accum, "params": model.n_params()}, open(os.path.join(a.out, "run.json"), "w"), indent=1)

    def snapshot():
        return {"model": model.state_dict(), "optim": opt.state_dict(), "scaler": scaler.state_dict() if scaler.is_enabled() else None,
                "step": step, "best": best, "cfg": cfg.to_dict(), "train_cfg": tc, "max_steps": max_steps, "seconds": spent + time.time() - t0,
                "tokenizer": data.tok_json, "eos": data.meta["eos"], "data_sha": data.meta["sha256"]["train.bin"]}

    def save_best(bpc):
        atomic_save({"model": model.state_dict(), "cfg": cfg.to_dict(), "tokenizer": data.tok_json, "eos": data.meta["eos"], "step": step, "bpc": bpc,
                     "data_sha": data.meta["sha256"]["train.bin"]}, best_path)

    t0 = time.time(); deadline = t0 + a.hours * 3600 - a.margin_min * 60; last_save = t0
    mlog = open(os.path.join(a.out, "metrics.jsonl"), "a", encoding="utf-8")
    model.train(); seen_t, tick = 0, time.time(); session = 0; reason = "max_steps"
    while step < max_steps:
        if time.time() > deadline: reason = "time"; break
        if a.max_steps_now and session >= a.max_steps_now: reason = "session_steps"; break
        lr = lr_at(step, max_steps, tc["warmup"], tc["lr"], tc["min_lr_ratio"])
        for g in opt.param_groups: g["lr"] = lr
        lsum = 0.0
        for _ in range(accum):
            x, y = data.batch(tc["micro"], cfg.block, rng, dev)
            with ctx:
                _, loss = run(x, y)
            scaler.scale(loss / accum).backward(); lsum += loss.item() / accum
        if not math.isfinite(lsum): raise SystemExit(f"الخسارة صارت {lsum} عند الخطوة {step}: خفّض --lr")
        scaler.unscale_(opt); gn = torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0).item()
        scaler.step(opt); scaler.update(); opt.zero_grad(set_to_none=True)
        step += 1; session += 1; seen_t += tok_step
        if step % 20 == 0 or step == 1:
            dt = time.time() - tick; tps = seen_t / max(dt, 1e-9); seen_t, tick = 0, time.time()
            log(f"خطوة {step}/{max_steps} | خسارة {lsum:.4f} | lr {lr:.2e} | تدرج {gn:.2f} | {tps:,.0f} رمز/ث")
            mlog.write(json.dumps({"step": step, "loss": round(lsum, 5), "lr": lr, "gnorm": round(gn, 3), "tok_s": round(tps)}) + "\n"); mlog.flush()
        if step % a.eval_every == 0 or step == max_steps:
            vl, bpc = evaluate(model, data, cfg.block, a.eval_windows, tc["micro"], dev, ctx)
            log(f"تحقق: خسارة {vl:.4f} | bits/char {bpc:.4f}" + (" ← أفضل" if bpc < best else ""))
            mlog.write(json.dumps({"step": step, "val_loss": round(vl, 5), "bpc": round(bpc, 5)}) + "\n"); mlog.flush()
            if bpc < best: best = bpc; save_best(bpc)
        if time.time() - last_save > a.save_every_min * 60:
            atomic_save(snapshot(), last); last_save = time.time(); log("حُفظت نقطة الاستئناف")
            if on_save:
                try: on_save(last)
                except Exception as e: log("تعذّر رفع النسخة الاحتياطية:", e)
    if not os.path.exists(best_path) or session and step % a.eval_every:
        vl, bpc = evaluate(model, data, cfg.block, a.eval_windows, tc["micro"], dev, ctx)
        if bpc < best or not os.path.exists(best_path): best = min(best, bpc); save_best(bpc)
    atomic_save(snapshot(), last)
    summary = {"step": step, "max_steps": max_steps, "best_bpc": round(best, 5), "stopped": reason, "hours_total": round((spent + time.time() - t0) / 3600, 2), "params": model.n_params()}
    json.dump(summary, open(os.path.join(a.out, "summary.json"), "w"), indent=1)
    log("انتهت الجلسة:", summary)
    return summary


if __name__ == "__main__":
    main()
