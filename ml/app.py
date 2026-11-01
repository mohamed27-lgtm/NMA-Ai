"""خادم Flask يقدّم النموذج المدرَّب عبر واجهة ويب و REST API.

التشغيل:  python app.py     ثم افتح  http://localhost:5000
"""
import json
import os
import sys
import time

import joblib
import numpy as np
from flask import Flask, jsonify, render_template, request

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ROOT, "src"))
from preprocess import normalize  # noqa: E402

MODEL_PATH = os.path.join(ROOT, "model", "sentiment.joblib")
METRICS_PATH = os.path.join(ROOT, "model", "metrics.json")
MAX_CHARS = 2000
UNSURE_BELOW = 0.58  # أقل من هذه الثقة نقول "غير حاسم" بدل التخمين

if not os.path.exists(MODEL_PATH):
    sys.exit("النموذج غير موجود. شغّل أولًا:  python src/train.py")

model = joblib.load(MODEL_PATH)
with open(METRICS_PATH, encoding="utf-8") as fh:
    METRICS = json.load(fh)

_word_vec = model.named_steps["features"].transformer_list[0][1]
_clf = model.named_steps["clf"]
_word_names = _word_vec.get_feature_names_out()
_word_coef = _clf.coef_[0][: len(_word_names)]  # معاملات ميزات الكلمات (موجب = إيجابي)

app = Flask(__name__, template_folder=os.path.join(ROOT, "web"), static_folder=os.path.join(ROOT, "web", "static"))
app.json.ensure_ascii = False


def explain(clean: str, top: int = 5):
    """أهم الكلمات التي دفعت القرار: المعامل × وزن الكلمة في هذا النص."""
    row = _word_vec.transform([clean])
    idx = row.indices
    contrib = row.data * _word_coef[idx]
    order = np.argsort(contrib)
    neg = [{"word": _word_names[idx[i]], "score": round(float(contrib[i]), 3)} for i in order[:top] if contrib[i] < 0]
    pos = [{"word": _word_names[idx[i]], "score": round(float(contrib[i]), 3)} for i in order[::-1][:top] if contrib[i] > 0]
    return {"positive": pos, "negative": neg}


def predict_one(text: str):
    clean = normalize(text)
    if len(clean.split()) < 2:
        return None, "النص قصير جدًا بعد التنظيف. اكتب جملة عربية من كلمتين على الأقل (الإيموجي والروابط لا تُحسب)."
    p_pos = float(model.predict_proba([clean])[0][1])
    conf = max(p_pos, 1 - p_pos)
    label = "unsure" if conf < UNSURE_BELOW else ("positive" if p_pos >= 0.5 else "negative")
    return {
        "label": label,
        "p_positive": round(p_pos, 4),
        "p_negative": round(1 - p_pos, 4),
        "confidence": round(conf, 4),
        "cleaned_text": clean,
        "explanation": explain(clean),
    }, None


@app.get("/")
def index():
    return render_template("index.html", m=METRICS)


@app.get("/api/health")
def health():
    return jsonify(status="ok", model="tfidf-logreg-ar-sentiment", accuracy=METRICS["accuracy"])


@app.get("/api/metrics")
def metrics():
    return jsonify(METRICS)


@app.post("/api/predict")
def api_predict():
    body = request.get_json(silent=True) or {}
    text = body.get("text")
    if not isinstance(text, str) or not text.strip():
        return jsonify(error="أرسل JSON بالشكل {\"text\": \"...\"}"), 400
    if len(text) > MAX_CHARS:
        return jsonify(error=f"النص أطول من الحد المسموح ({MAX_CHARS} حرفًا)."), 413
    t0 = time.perf_counter()
    result, err = predict_one(text)
    if err:
        return jsonify(error=err), 422
    result["latency_ms"] = round((time.perf_counter() - t0) * 1000, 1)
    return jsonify(result)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=False)
