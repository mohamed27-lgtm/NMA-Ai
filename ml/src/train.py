"""تدريب مصنّف مشاعر عربي من الصفر وتقييمه بصدق.

التشغيل:  python src/train.py
المخرجات: model/sentiment.joblib  و  model/metrics.json
"""
import json
import os
import sys
import time

import joblib
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix, f1_score
from sklearn.model_selection import train_test_split
from sklearn.pipeline import FeatureUnion, Pipeline

sys.path.insert(0, os.path.dirname(__file__))
from data import load_clean  # noqa: E402

ROOT = os.path.join(os.path.dirname(__file__), "..")
MODEL_DIR = os.path.join(ROOT, "model")
SEED = 42


def build(C: float) -> Pipeline:
    features = FeatureUnion([
        ("word", TfidfVectorizer(analyzer="word", ngram_range=(1, 2), min_df=2, sublinear_tf=True)),
        ("char", TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 5), min_df=3, sublinear_tf=True, max_features=300_000)),
    ])
    return Pipeline([("features", features), ("clf", LogisticRegression(C=C, max_iter=2000, solver="liblinear"))])


def main():
    t0 = time.time()
    train, test, stats = load_clean()
    X, y = [t for t, _ in train], np.array([l for _, l in train])
    Xte, yte = [t for t, _ in test], np.array([l for _, l in test])
    print(f"بيانات نظيفة: تدريب={len(X)} اختبار={len(Xte)}  (بعد حذف التكرار والتسرّب)")

    # 1) اختيار الإعدادات على مجموعة تحقق منفصلة (وليس على الاختبار)
    Xtr, Xval, ytr, yval = train_test_split(X, y, test_size=0.15, random_state=SEED, stratify=y)
    best_C, best_acc = None, 0.0
    for C in (0.3, 1.0, 3.0, 10.0):
        acc = accuracy_score(yval, build(C).fit(Xtr, ytr).predict(Xval))
        print(f"  C={C:<5} دقة التحقق={acc:.4f}")
        if acc > best_acc:
            best_C, best_acc = C, acc
    print(f"الأفضل: C={best_C}")

    # 2) التدريب النهائي على كل بيانات التدريب
    model = build(best_C).fit(X, y)

    # 3) التقييم مرة واحدة على الاختبار الذي لم يره النموذج
    pred = model.predict(Xte)
    acc, f1 = accuracy_score(yte, pred), f1_score(yte, pred, average="macro")
    majority = max(np.mean(yte), 1 - np.mean(yte))
    print(f"\nدقة الاختبار: {acc:.4f} | F1: {f1:.4f} | خط الأساس (التخمين بالأكثر): {majority:.4f}")
    print(classification_report(yte, pred, target_names=["سلبي", "إيجابي"], digits=3))

    os.makedirs(MODEL_DIR, exist_ok=True)
    joblib.dump(model, os.path.join(MODEL_DIR, "sentiment.joblib"), compress=3)
    metrics = {
        "accuracy": round(float(acc), 4),
        "macro_f1": round(float(f1), 4),
        "majority_baseline": round(float(majority), 4),
        "best_C": best_C,
        "validation_accuracy": round(float(best_acc), 4),
        "confusion_matrix": confusion_matrix(yte, pred).tolist(),
        "data": stats,
        "train_seconds": round(time.time() - t0, 1),
    }
    with open(os.path.join(MODEL_DIR, "metrics.json"), "w", encoding="utf-8") as fh:
        json.dump(metrics, fh, ensure_ascii=False, indent=2)
    print("تم الحفظ في model/  | الزمن:", metrics["train_seconds"], "ثانية")


if __name__ == "__main__":
    main()
