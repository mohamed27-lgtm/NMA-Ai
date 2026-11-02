"""يبني corpus.txt: نص عربي نظيف من تغريدات (Apache-2.0) + أي ملفات نصية تضيفها أنت (معرفتك الخاصة).
    python prepare.py                       # من بيانات المشروع
    python prepare.py --extra my_notes.txt  # تضيف نصوصك (تُكرَّر لتأخذ وزنًا أكبر عبر --extra-weight)
ويكتب بجانبه corpus.manifest.json: المصادر، الترخيص، ما حُذف ولماذا، وبصمة sha256 لإعادة الإنتاج."""
import argparse, glob, hashlib, json, os, random, re, time

HERE = os.path.dirname(os.path.abspath(__file__))
ALLOWED = re.compile(r"[^؀-ۿa-zA-Z0-9\s.,!?؟،؛:()\-\"'/+*=%@#_\n]")
URL = re.compile(r"https?://\S+|www\.\S+")
MENTION = re.compile(r"@\w+")
TATWEEL = re.compile("[ـً-ْ]")        # التطويل والتشكيل
HASHTAG = re.compile(r"#\w+")
NORM_DROP = re.compile(r"[^ء-ي]")          # للمقارنة فقط: الحروف العربية دون أرقام ورموز
ALEF = str.maketrans("أإآٱ", "اااا")


def clean(line):
    line = URL.sub(" ", line)
    line = MENTION.sub(" ", line)
    line = TATWEEL.sub("", line)
    line = ALLOWED.sub(" ", line)
    line = re.sub(r"(.)\1{3,}", r"\1\1\1", line)     # تكرار الحرف أكثر من 3 مرات
    return re.sub(r"\s+", " ", line).strip()


def near_key(line, n=32):
    """مفتاح التشابه: أول n حرفًا عربيًا بعد حذف الهاشتاقات والأرقام. يلتقط إعادة التغريد المعدّلة قليلًا."""
    return NORM_DROP.sub("", HASHTAG.sub(" ", line).translate(ALEF))[:n]


def spammy(line):
    tags, words = HASHTAG.findall(line), line.split()
    return len(tags) > 3 or (bool(words) and len(tags) / len(words) > 0.4)


def keep_line(t, seen, near, drop, max_line=400):
    """يقرر هل يُقبل السطر النظيف t، ويحدّث مجموعات التكرار وعدّادات المحذوف."""
    if len(t) < 25 or len(re.findall(r"[؀-ۿ]", t)) < 0.5 * len(t): drop["short_or_foreign"] += 1; return False
    if len(t) > max_line: drop["too_long"] += 1; return False
    if t in seen: drop["exact_dup"] += 1; return False
    if spammy(t): drop["spam"] += 1; return False
    k = near_key(t)
    if len(k) >= 20 and k in near: drop["near_dup"] += 1; return False
    seen.add(t); near.add(k)
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=os.path.join(HERE, "..", "ml", "data", "*.tsv"))
    ap.add_argument("--extra", nargs="*", default=[])
    ap.add_argument("--extra-weight", type=int, default=3)
    ap.add_argument("--max-chars", type=int, default=4_000_000)
    ap.add_argument("--max-line", type=int, default=400)
    ap.add_argument("--out", default=os.path.join(HERE, "data", "corpus.txt"))
    a = ap.parse_args()
    seen, near, lines = set(), set(), []
    drop = dict(raw=0, short_or_foreign=0, too_long=0, exact_dup=0, spam=0, near_dup=0)
    files = sorted(glob.glob(a.src))
    for f in files:
        for raw in open(f, encoding="utf-8", errors="ignore"):
            drop["raw"] += 1
            t = clean(raw.rstrip("\n").split("\t", 1)[-1])      # نحذف عمود التصنيف
            if keep_line(t, seen, near, drop, a.max_line):
                lines.append(t)
    random.Random(7).shuffle(lines)
    out, total = [], 0
    for t in lines:
        if total + len(t) + 1 > a.max_chars: break
        out.append(t); total += len(t) + 1
    extra = []
    for f in a.extra:
        for raw in open(f, encoding="utf-8"):
            t = clean(raw)
            if t: extra.append(t)
    out = out + extra * a.extra_weight
    random.Random(8).shuffle(out)
    body = "\n".join(out) + "\n"
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    open(a.out, "w", encoding="utf-8").write(body)
    man = {"created": time.strftime("%Y-%m-%d %H:%M:%S"), "sources": [os.path.basename(f) for f in files] + [os.path.basename(f) for f in a.extra],
           "license_note": "التغريدات: Apache-2.0 (انظر ml/data). نصوصك الخاصة (--extra): مسؤوليتك أن تملك حق استعمالها.",
           "lines": len(out), "chars": len(body), "own_lines": len(extra), "own_weight": a.extra_weight if extra else 0,
           "dropped": drop, "sha256": hashlib.sha256(body.encode("utf-8")).hexdigest()}
    open(a.out.replace(".txt", ".manifest.json"), "w", encoding="utf-8").write(json.dumps(man, ensure_ascii=False, indent=1))
    print(f"{len(out)} سطر | {len(body):,} حرف | من نصوصك: {len(extra)} سطر ×{a.extra_weight if extra else 0}")
    print("المحذوف:", {k: v for k, v in drop.items() if k != "raw"}, "من", drop["raw"])


if __name__ == "__main__":
    main()
