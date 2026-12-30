"""تشغيل كامل في Kaggle بخلية واحدة: البيانات ← التدريب ← التقييم ← رفع كل شيء مشفّرًا إلى nibras-brain.

في Kaggle: Settings ← Accelerator: GPU، وInternet: On. ثم Add-ons ← Secrets وأضف NIBRAS_KEY وBRAIN_TOKEN.
    !git clone -b stage-2-own-model --depth 1 https://github.com/mohamed27-lgtm/NMA-Ai.git
    %run NMA-Ai/nma-lm/kaggle_run.py --size small --hours 8

الجلسة التالية بالأمر نفسه: تجد البيانات والنموذج في الخزنة وتكمل من حيث توقفت."""
import argparse, json, os, shutil, sys, tarfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import vault as V  # noqa: E402


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def secrets():
    try:
        from kaggle_secrets import UserSecretsClient
        c = UserSecretsClient()
        for k in ("NIBRAS_KEY", "BRAIN_TOKEN", "HF_TOKEN"):
            if not os.environ.get(k):
                try: os.environ[k] = c.get_secret(k)
                except Exception: pass
    except ImportError:
        pass
    for k in ("NIBRAS_KEY", "BRAIN_TOKEN"):
        if not os.environ.get(k): raise SystemExit(f"السر {k} غير موجود. في Kaggle: Add-ons ← Secrets ← Add secret، وفعّله لهذا الـ notebook.")


def fetch_knowledge(gh, dst):
    """ملفاتك المعرفية من فرع brain (knowledge/*). المحادثات لا تُستعمل للتدريب: فيها أجوبة نماذج أخرى."""
    r = gh._r("GET", f"{V.API}/repos/{gh.repo}/git/trees/brain", ok=(200, 404, 409), params={"recursive": "1"})
    if r.status_code != 200: return 0
    n = 0
    for f in r.json().get("tree", []):
        p = f.get("path", "")
        if f.get("type") == "blob" and p.startswith("knowledge/") and p.endswith((".md", ".txt")) and "/" not in p[10:]:
            b = gh._r("GET", f"{V.API}/repos/{gh.repo}/git/blobs/{f['sha']}", headers={"Accept": "application/vnd.github.raw+json"})
            os.makedirs(dst, exist_ok=True); open(os.path.join(dst, os.path.basename(p)), "wb").write(b.content); n += 1
    return n


def tar_dir(src, path):
    with tarfile.open(path, "w") as t:
        for f in sorted(os.listdir(src)): t.add(os.path.join(src, f), arcname=f)


def untar(path, dst):
    os.makedirs(dst, exist_ok=True)
    with tarfile.open(path) as t:
        for m in t.getmembers():
            if not m.isfile() or "/" in m.name or m.name.startswith("."): raise SystemExit("ملف بيانات غير متوقع في الخزنة: " + m.name)
        try: t.extractall(dst, filter="data")
        except TypeError: t.extractall(dst)                              # Python أقدم: الأسماء فُحصت أعلاه


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--size", default="small"); ap.add_argument("--hours", type=float, default=8.0)
    ap.add_argument("--data", default="data-v1", help="اسم نسخة البيانات في الخزنة"); ap.add_argument("--run", default=None, help="اسم التجربة (افتراضيًا: الحجم + البيانات)")
    ap.add_argument("--wiki", default="300M"); ap.add_argument("--code", default="200M"); ap.add_argument("--tweets", default="5M")
    ap.add_argument("--vocab", type=int, default=16000); ap.add_argument("--block", type=int, default=1024); ap.add_argument("--micro", type=int, default=16)
    ap.add_argument("--backup-hours", type=float, default=2.0, help="رفع نسخة احتياطية كل كذا ساعة")
    ap.add_argument("--work", default="/kaggle/working/nibras" if os.path.isdir("/kaggle/working") else os.path.join(HERE, "work"))
    ap.add_argument("--train-args", default="", help="خيارات إضافية لـ train_gpu.py")
    a = ap.parse_args(argv)
    run = a.run or f"{a.size}-{a.data}"
    secrets(); key = V.key_from_env(); gh = V.GitHub()
    gh.check_private()
    log(f"الخزنة {gh.repo} خاصة ✓ | بصمة المفتاح {V.fingerprint(key)} | التجربة {run}")
    have = {e["name"] for e in V.listing(gh)}
    data_dir, out = os.path.join(a.work, a.data), os.path.join(a.work, "runs", run)
    os.makedirs(out, exist_ok=True)

    # 1) البيانات
    if os.path.exists(os.path.join(data_dir, "meta.json")):
        log("البيانات موجودة محليًا")
    elif a.data + ".tar" in have:
        log("تنزيل البيانات من الخزنة…"); tp = os.path.join(a.work, a.data + ".tar")
        V.pull(gh, key, a.data + ".tar", tp); untar(tp, data_dir); os.remove(tp)
    else:
        import data as D
        own = os.path.join(a.work, "own"); n = fetch_knowledge(gh, own)
        log(f"بناء البيانات: ويكيبيديا {a.wiki}، كود {a.code}، تغريدات {a.tweets}، ملفاتك {n}")
        S = []
        if n: S.append(("own", 10**12, D.src_own(0, own)))
        if D.size(a.tweets): S.append(("tweets", D.size(a.tweets), D.src_tweets(0)))
        if D.size(a.wiki): S.append(("wiki_ar", D.size(a.wiki), D.src_wiki(0)))
        if D.size(a.code): S.append(("code", D.size(a.code), D.src_code(0)))
        D.build(data_dir, S, vocab=a.vocab)
        tp = os.path.join(a.work, a.data + ".tar"); tar_dir(data_dir, tp)
        log("رفع البيانات مشفّرة…"); V.push(gh, key, tp, a.data + ".tar", note="data"); os.remove(tp)
    shutil.rmtree(os.path.join(a.work, "own"), ignore_errors=True)          # لا نترك نسخة غير مشفّرة من ملفاتك

    # 2) التدريب (مع الاستئناف)
    last = os.path.join(out, "last.pt")
    if not os.path.exists(last) and run + "-last.pt" in have:
        log("تنزيل آخر نقطة من الخزنة للاستئناف…"); V.pull(gh, key, run + "-last.pt", last)
    state = {"t": time.time()}
    def backup(p):
        if time.time() - state["t"] >= a.backup_hours * 3600:
            log("رفع نسخة احتياطية…"); V.push(gh, key, p, run + "-last.pt", note="backup"); state["t"] = time.time()
    import train_gpu as TG
    args = ["--data", data_dir, "--out", out, "--size", a.size, "--block", str(a.block), "--micro", str(a.micro), "--hours", str(a.hours), "--resume"] + a.train_args.split()
    summ = TG.main(args, on_save=backup)

    # 3) التقييم ثم الرفع
    import eval_code as E
    rep = E.score(E.load_tasks(), E.model_completions(os.path.join(out, "best.pt"), E.load_tasks()))
    meta = json.load(open(os.path.join(data_dir, "meta.json"), encoding="utf-8"))
    src = {k: {"chars": v.get("chars", 0), **({"error": v["error"]} if "error" in v else {})} for k, v in meta["sources"].items()}
    for k, v in src.items():
        if not v["chars"]: log(f"⚠ المصدر {k} لم يعطِ أي بيانات" + (": " + v["error"] if "error" in v else ""))
    report = {"run": run, "summary": summ, "sources": src, "coding_ar": {k: rep[k] for k in ("pass@1", "passed", "total", "by_domain")}, "date": time.strftime("%Y-%m-%d %H:%M")}
    json.dump(report, open(os.path.join(out, "report.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    log("رفع النموذج والتقرير مشفّرين…")
    for f, n in (("last.pt", "-last.pt"), ("best.pt", "-best.pt"), ("report.json", "-report.json"), ("metrics.jsonl", "-metrics.jsonl")):
        V.push(gh, key, os.path.join(out, f), run + n, note=f)
    print("\n" + "=" * 60)
    print(f"التجربة {run}: الخطوة {summ['step']}/{summ['max_steps']} | أفضل bits/char {summ['best_bpc']} | البرمجة pass@1 {rep['pass@1']:.0%} ({rep['passed']}/{rep['total']})")
    print("توقّف بسبب:", {"time": "انتهاء وقت الجلسة: شغّل الأمر نفسه مرة أخرى ليكمل", "max_steps": "اكتمل التدريب المخطط", "session_steps": "حد خطوات الجلسة"}.get(summ["stopped"], summ["stopped"]))
    print("انسخ هذا السطر وأرسله في المحادثة:")
    print("NIBRAS-REPORT " + json.dumps({"run": run, "step": summ["step"], "max": summ["max_steps"], "bpc": summ["best_bpc"], "pass": rep["passed"], "of": rep["total"], "h": summ["hours_total"], "params": summ["params"], "src": {k: round(v["chars"] / 1e6, 1) for k, v in src.items()}, "err": [k for k, v in src.items() if "error" in v]}, ensure_ascii=False))
    return report


if __name__ == "__main__":
    main()
