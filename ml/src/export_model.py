"""تصدير النموذج المدرَّب إلى JSON ليعمل داخل التطبيق (JavaScript) دون خادم.

التشغيل:  python src/export_model.py
المخرجات: ../www/model.json
"""
import json
import os

import joblib

ROOT = os.path.join(os.path.dirname(__file__), "..")
OUT = os.path.join(ROOT, "..", "www", "model.json")


def part(vec, coef):
    return {
        "terms": [str(t) for t in vec.get_feature_names_out()],
        "idf": [round(float(x), 4) for x in vec.idf_],
        "coef": [round(float(c), 4) for c in coef],
    }


def main():
    model = joblib.load(os.path.join(ROOT, "model", "sentiment.joblib"))
    metrics = json.load(open(os.path.join(ROOT, "model", "metrics.json"), encoding="utf-8"))
    word = model.named_steps["features"].transformer_list[0][1]
    char = model.named_steps["features"].transformer_list[1][1]
    clf = model.named_steps["clf"]
    nw = len(word.vocabulary_)
    coef = clf.coef_[0]
    payload = {
        "word": part(word, coef[:nw]),
        "char": part(char, coef[nw:]),
        "intercept": round(float(clf.intercept_[0]), 6),
        "unsure_below": 0.58,
        "metrics": {k: metrics[k] for k in ("accuracy", "macro_f1", "majority_baseline")} | {"train": metrics["data"]["train"], "test": metrics["data"]["test"]},
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"word={nw:,} char={len(coef) - nw:,}  ->  {os.path.getsize(OUT) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
