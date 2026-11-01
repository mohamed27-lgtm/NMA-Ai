"""تحميل البيانات مع إزالة التكرار ومنع تسرّب بيانات الاختبار إلى التدريب."""
import os
from preprocess import normalize

DATA_DIR = os.path.join(os.path.dirname(__file__), "..", "data")
SUFFIX = "_Arabic_tweets_{}_20190413.tsv"


def _read(split: str, label: str):
    path = os.path.join(DATA_DIR, f"{split}{SUFFIX.format('positive' if label == 'pos' else 'negative')}")
    rows = []
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if "\t" not in line:
                continue
            _, text = line.split("\t", 1)
            clean = normalize(text)
            if len(clean.split()) >= 2:  # نتجاهل التغريدات الفارغة بعد حذف الإيموجي
                rows.append((clean, 1 if label == "pos" else 0))
    return rows


def load_clean():
    train = _read("train", "pos") + _read("train", "neg")
    test = _read("test", "pos") + _read("test", "neg")
    stats = {"train_raw": len(train), "test_raw": len(test)}

    # 1) إزالة التكرار داخل كل مجموعة (إعادة التغريد)
    def dedupe(rows):
        seen, out = {}, []
        for t, y in rows:
            if t not in seen:
                seen[t] = y
                out.append((t, y))
            elif seen[t] != y:  # نفس النص بتصنيفين متناقضين: نحذفه
                seen[t] = None
        return [(t, y) for t, y in out if seen[t] is not None]

    train, test = dedupe(train), dedupe(test)
    # 2) إزالة أي نص اختبار موجود في التدريب (منع التسرّب)
    train_texts = {t for t, _ in train}
    test = [(t, y) for t, y in test if t not in train_texts]
    stats.update(train=len(train), test=len(test))
    return train, test, stats
