"""اختبار البرمجة بالعربية: مهام بوصف عربي، والنتيجة بتشغيل اختبارات حقيقية (pass@1)، لا بالتخمين.

    python eval_code.py --ckpt runs/small/best.pt          # نموذجنا
    python eval_code.py --completions answers.jsonl        # أجوبة أي نموذج آخر: {"id", "completion"} في كل سطر

قاعدة صارمة: eval/coding_ar.jsonl للتقييم فقط. خط البيانات يحذف أي وثيقة تحتوي أسئلته، ولا يدخل التدريب أبدًا.
الكود المولَّد يُشغَّل في عملية منفصلة بمهلة وحدود ذاكرة، داخل مجلد مؤقت."""
import argparse, json, os, subprocess, sys, tempfile, time
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
TASKS = os.path.join(HERE, "eval", "coding_ar.jsonl")
STOPS = ("\ndef ", "\nclass ", "\nif __name__", "\nprint(", "\nassert ", "\n#", "\n```", "\n\n\n")


def load_tasks(path=TASKS):
    return [json.loads(l) for l in open(path, encoding="utf-8") if l.strip()]


def _limits(mem_mb):
    def f():
        try:
            import resource
            resource.setrlimit(resource.RLIMIT_AS, (mem_mb << 20, mem_mb << 20))
            resource.setrlimit(resource.RLIMIT_CPU, (15, 15))
            resource.setrlimit(resource.RLIMIT_FSIZE, (10 << 20, 10 << 20))
        except Exception:
            pass
    return f


def run_one(task, completion, timeout=10, mem_mb=1024):
    prog = task["prompt"] + completion + "\n\n" + task["tests"]
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "t.py"); open(p, "w", encoding="utf-8").write(prog)
        try:
            r = subprocess.run([sys.executable, "-I", "-S", p], cwd=d, capture_output=True, text=True, timeout=timeout,
                               env={"PATH": "/usr/bin:/bin", "PYTHONIOENCODING": "utf-8"}, preexec_fn=_limits(mem_mb) if os.name == "posix" else None)
            return r.returncode == 0, (r.stderr or "")[-400:]
        except subprocess.TimeoutExpired:
            return False, "timeout"


def cut(text):
    i = min([text.find(s) for s in STOPS if s in text] or [len(text)])
    return text[:i]


def model_completions(ckpt, tasks, max_new=300, device=None):
    import torch
    sys.path.insert(0, HERE)
    from gpt import GPT, Config
    from tokenizer import load_tokenizer
    st = torch.load(ckpt, map_location="cpu", weights_only=False)
    dev = torch.device(device or ("cuda" if torch.cuda.is_available() else "cpu"))
    m = GPT(Config(**st["cfg"])).to(dev); m.load_state_dict(st["model"]); m.eval()
    tok, eos = load_tokenizer(st["tokenizer"]), st["eos"]
    out = {}
    for t in tasks:
        new = min(max_new, m.cfg.block // 2)                 # السياق القصير: نترك نصفه على الأقل للسؤال
        ids = tok.encode(t["prompt"])[-(m.cfg.block - new):]
        y = m.generate(torch.tensor([ids], dtype=torch.long, device=dev), new, temperature=0, stop=eos)[0, len(ids):].tolist()
        out[t["id"]] = cut(tok.decode([i for i in y if i != eos]))
    return out


def score(tasks, comps, timeout=10):
    per, rows = defaultdict(lambda: [0, 0]), []
    for t in tasks:
        ok, err = run_one(t, comps.get(t["id"], ""), timeout)
        per[t["domain"]][0] += ok; per[t["domain"]][1] += 1
        rows.append({"id": t["id"], "domain": t["domain"], "pass": ok, "error": "" if ok else err.strip().split("\n")[-1][:160]})
    n = sum(r["pass"] for r in rows)
    return {"pass@1": round(n / max(1, len(rows)), 4), "passed": n, "total": len(rows),
            "by_domain": {k: {"passed": a, "total": b} for k, (a, b) in sorted(per.items())}, "tasks": rows}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--ckpt"); g.add_argument("--completions")
    ap.add_argument("--out"); ap.add_argument("--timeout", type=int, default=10)
    a = ap.parse_args(argv)
    tasks = load_tasks()
    if a.ckpt: comps = model_completions(a.ckpt, tasks)
    else: comps = {r["id"]: r["completion"] for r in map(json.loads, open(a.completions, encoding="utf-8")) if r}
    rep = score(tasks, comps, a.timeout); rep["model"] = a.ckpt or a.completions; rep["date"] = time.strftime("%Y-%m-%d")
    print(f"pass@1 = {rep['pass@1']:.1%} ({rep['passed']}/{rep['total']})")
    for k, v in rep["by_domain"].items(): print(f"  {k:12} {v['passed']}/{v['total']}")
    if a.out: json.dump(rep, open(a.out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return rep


if __name__ == "__main__":
    main()
