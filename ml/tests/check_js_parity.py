"""يتحقق أن محرك JavaScript (www/engine.js) يعطي نفس نتائج نموذج Python على نصوص خام.

التشغيل من مجلد ml:  python tests/check_js_parity.py     (يتطلب Node.js)
"""
import json
import os
import subprocess
import sys
import tempfile

import joblib

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
sys.path.insert(0, os.path.join(ROOT, "src"))
from preprocess import normalize  # noqa: E402

EDGE = [
    "الحمدلله ممتاز وشكرا لكم جميعا", "أحلى مدرسة في الدنيا!!!", "حلوووووو جدااااا 😍😍 @user https://t.co/abc #رائع_جدا",
    "Great service شكرا ABC 123", "الْحَمْدُ لِلّهِ رَبِّ الْعَالَمِينَ", "ـــ تـطـويـل ـــ كلمة", "تعبت من هالحياة وكل شي صار صعب",
    "ما في أمل … والله", "@محمد_علي اهلا وسهلا بك يا غالي", "مؤمن ومئات الأسئلة وإنشاء الله", "اليوم الجو حار",
]


def main():
    model = joblib.load(os.path.join(ROOT, "model", "sentiment.joblib"))
    raw = list(EDGE)
    for name in ("test_Arabic_tweets_positive_20190413.tsv", "test_Arabic_tweets_negative_20190413.tsv"):
        with open(os.path.join(ROOT, "data", name), encoding="utf-8", errors="replace") as fh:
            for i, line in enumerate(fh):
                if i >= 1500:
                    break
                if "\t" in line:
                    raw.append(line.rstrip("\n").split("\t", 1)[1])
    cases = []
    for t in raw:
        c = normalize(t)
        if len(c.split()) < 2:
            cases.append({"text": t, "short": True})
        else:
            cases.append({"text": t, "p": float(model.predict_proba([c])[0][1]), "clean": c})
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as fh:
        json.dump(cases, fh, ensure_ascii=False)
        path = fh.name
    try:
        r = subprocess.run(["node", os.path.join(HERE, "check_js_parity.js"), path], capture_output=True, text=True)
    finally:
        os.unlink(path)
    print(r.stdout + r.stderr)
    sys.exit(r.returncode)


if __name__ == "__main__":
    main()
