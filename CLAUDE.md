# سياق المشروع لأي جلسة جديدة

المالك: محمد (mohamed27-lgtm). يكتب بالدارجة المغربية والعربية: أجبه بلغته، باختصار، بلا مصطلحات زائدة. يعمل من هاتف أندرويد.
دورك: فريق الذكاء الاصطناعي كله (إدارة، بحث، بيانات، هندسة). اقرأ `ROADMAP.md` أولًا: فيه كل القرارات والنتائج. حدّثه في آخر كل جلسة.

## المستودعات
- `NMA-Ai` (هذا، **عام**): التطبيق (`www/`)، الخادم (`worker/`)، النموذج (`nma-lm/`). لا أسرار ولا بيانات شخصية هنا أبدًا.
- `nibras-brain` (**خاص**): فرع `brain` فيه محادثات المالك وذاكرته وملفاته (يكتبه الخادم)، وإصدار `vault` فيه البيانات والأوزان مشفّرة.

## قواعد
- لا تدرّب على مخرجات Claude أو Gemini أو أي نموذج آخر، ولا على محادثات المالك. بيانات مرخّصة وملفات المالك فقط.
- لا تطلب المفتاح `NIBRAS_KEY` أو أي رمز في المحادثة. إن لصقه المالك، اطلب منه تغييره.
- اعمل في فرع، شغّل الاختبارات، واطلب موافقة المالك قبل الدمج في `main`. الدمج في `main` يبني APK وينشر الخادم (تعديلات `nma-lm/` والتوثيق لا تبني).
- لا تجعل أي مستودع عامًا أو خاصًا بنفسك: هذا قرار المالك.

## الاختبارات
```bash
node tests/providers.test.js && node tests/worker.test.js && node tests/docs.test.js && node tests/brain.test.js
python tests/ui-smoke/run.py /tmp/shots             # الواجهة في Chrome
cd nma-lm && python -m unittest discover -s tests   # النموذج (يحتاج torch وpyarrow)
```

## التدريب
في Kaggle (GPU + Internet + الأسرار NIBRAS_KEY وBRAIN_TOKEN):
`!git clone -b <الفرع> --depth 1 https://github.com/mohamed27-lgtm/NMA-Ai.git ` ثم `%run NMA-Ai/nma-lm/kaggle_run.py --size small --hours 8`
النتيجة سطر `NIBRAS-REPORT {...}` يرسله المالك في المحادثة. سجّله في جدول النتائج في ROADMAP.md.
