"""يبني corpus.txt: نص عربي نظيف من تغريدات (Apache-2.0) + أي ملفات نصية تضيفها أنت (معرفتك الخاصة).
    python prepare.py                       # من بيانات المشروع
    python prepare.py --extra my_notes.txt  # تضيف نصوصك (تُكرَّر لتأخذ وزنًا أكبر عبر --extra-weight)
"""
import argparse, glob, os, random, re

HERE = os.path.dirname(os.path.abspath(__file__))
ALLOWED = re.compile(r"[^؀-ۿa-zA-Z0-9\s.,!?؟،؛:()\-\"'/+*=%@#_\n]")
URL = re.compile(r"https?://\S+|www\.\S+")
MENTION = re.compile(r"@\w+")
TATWEEL = re.compile("[ـً-ْ]")        # التطويل والتشكيل


def clean(line):
    line = URL.sub(" ", line)
    line = MENTION.sub(" ", line)
    line = TATWEEL.sub("", line)
    line = ALLOWED.sub(" ", line)
    line = re.sub(r"(.)\1{3,}", r"\1\1\1", line)     # تكرار الحرف أكثر من 3 مرات
    return re.sub(r"\s+", " ", line).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=os.path.join(HERE, "..", "ml", "data", "*.tsv"))
    ap.add_argument("--extra", nargs="*", default=[])
    ap.add_argument("--extra-weight", type=int, default=3)
    ap.add_argument("--max-chars", type=int, default=4_000_000)
    ap.add_argument("--out", default=os.path.join(HERE, "data", "corpus.txt"))
    a = ap.parse_args()
    seen, lines = set(), []
    for f in sorted(glob.glob(a.src)):
        for raw in open(f, encoding="utf-8", errors="ignore"):
            t = raw.rstrip("\n").split("\t", 1)[-1]          # نحذف عمود التصنيف
            t = clean(t)
            if len(t) < 25 or len(re.findall(r"[؀-ۿ]", t)) < 0.5 * len(t) or t in seen:
                continue
            seen.add(t); lines.append(t)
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
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    open(a.out, "w", encoding="utf-8").write("\n".join(out) + "\n")
    print(f"{len(out)} سطر | {sum(len(t) + 1 for t in out):,} حرف | من نصوصك: {len(extra)} سطر ×{a.extra_weight if extra else 0}")


if __name__ == "__main__":
    main()
