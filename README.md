# NMA-Ai

تطبيق أندرويد لمحادثة الذكاء الاصطناعي بالعربية، بتجربة شبيهة بـ ChatGPT وClaude: محادثات متعددة، رد يظهر مباشرة أثناء الكتابة، تنسيق Markdown وجداول وأكواد مع زر نسخ، وضع داكن، وواجهة عربية من اليمين لليسار.

**المستخدم لا يُدخل أي مفتاح**: يعمل التطبيق مباشرة عبر خادم وسيط يحتفظ بالمفاتيح سرًّا.

## كيف يعمل

```
التطبيق (هاتف المستخدم)  ──►  خادم وسيط (Cloudflare Worker)  ──►  Groq  ←→  Gemini  ←→  OpenRouter
        بلا أي مفتاح               يحمل المفاتيح كأسرار           تبديل تلقائي عند الازدحام أو الخطأ
```

المفاتيح لا تُكتب في الكود ولا في ملف APK أبدًا. تُحفظ كأسرار في GitHub وCloudflare فقط.

## التشغيل لأول مرة (مرة واحدة، نحو 10 دقائق)

**1) حساب Cloudflare مجاني** من https://dash.cloudflare.com/sign-up ثم افتح **Workers & Pages** مرة واحدة (ليُنشئ لك عنوان `workers.dev`).

**2) رمز Cloudflare:** من https://dash.cloudflare.com/profile/api-tokens اختر **Create Token** ثم قالب **Edit Cloudflare Workers**. انسخ الرمز. وانسخ **Account ID** من صفحة Workers & Pages.

**3) مفاتيح المزوّدين المجانية** (يكفي واحد، والأفضل الثلاثة للتبديل التلقائي):
[Groq](https://console.groq.com/keys) • [Gemini](https://aistudio.google.com/apikey) • [OpenRouter](https://openrouter.ai/keys)

**4) أضف الأسرار في GitHub:** المستودع ← **Settings** ← **Secrets and variables** ← **Actions** ← **New repository secret**، بهذه الأسماء بالضبط:

| الاسم | القيمة |
|---|---|
| `CLOUDFLARE_API_TOKEN` | رمز Cloudflare (خطوة 2) |
| `CLOUDFLARE_ACCOUNT_ID` | Account ID |
| `GROQ_API_KEY` | مفتاح Groq |
| `GEMINI_API_KEY` | مفتاح Gemini |
| `OPENROUTER_API_KEY` | مفتاح OpenRouter |

**5) شغّل البناء:** تبويب **Actions** ← **Build APK** ← **Run workflow**. يُنشر الخادم الوسيط تلقائيًا، ويُحقن عنوانه في التطبيق، ويُبنى APK.

**6) حمّل التطبيق:** تبويب **Releases** ← `latest` ← `NMA-Ai.apk`. ثبّته واسأل.

> إن لم تُضبط أسرار Cloudflare يُبنى التطبيق بوضع احتياطي يطلب مفتاحًا من المستخدم في الإعدادات.

## المزايا

- محادثة بتنسيق Markdown وجداول وأكواد، وتبديل تلقائي بين المزوّدين.
- 📎 إرفاق صور (تحليلها بنماذج ترى الصور) وملفات نصية/كود. ملفات PDF غير مدعومة بعد.
- 🎤 إملاء صوتي (Whisper على Groq) و«🔊 استماع» لقراءة الرد بصوت الهاتف.
- 🎨 وضع الرسم: يُترجم الوصف ثم يُولَّد بـ FLUX عبر Cloudflare Workers AI (حصة يومية مجانية محدودة).

## حدود يجب أن تعرفها

- **الحصة مشتركة:** كل المستخدمين يستهلكون حصة مفاتيحك المجانية نفسها. مع كثرة المستخدمين تظهر رسالة «الخدمة مشغولة». الحل لاحقًا: رفع الحصة بخطة مدفوعة لدى المزوّد.
- **الخادم الوسيط مفتوح لمن يعرف عنوانه:** أي شخص يستخرج العنوان من التطبيق يستطيع استخدامه. الحماية الحالية: حد 20 طلبًا في الدقيقة لكل عنوان، وسقف لطول المحادثة والرد. الحماية الأقوى (تسجيل دخول أو التحقق من أصالة التطبيق) تُضاف عند الحاجة.
- النسخة Debug موقّعة بمفتاح تجريبي: مناسبة للتجربة، وغير مخصصة للنشر على Google Play.

## الحسابات وتسجيل الدخول

عند إعطاء رمز Cloudflare صلاحية **Account ← D1 ← Edit** يُنشأ تلقائيًا قاعدة `nma-ai-db` وتُفعَّل الحسابات: تسجيل بالبريد وكلمة المرور (مشفّرة PBKDF2)، وجلسات موقّعة 30 يومًا، وتقييد لمحاولات الدخول. بدون هذه الصلاحية يعمل التطبيق بلا تسجيل دخول.

**الدخول بـ Google (اختياري):**
1. من https://console.cloud.google.com أنشئ مشروعًا ← **APIs & Services** ← **OAuth consent screen** (External) واملأ الاسم والبريد، ثم **Publish app** (لا يحتاج مراجعة لأن الصلاحيات أساسية).
2. **Credentials** ← **Create credentials** ← **OAuth client ID** ← النوع **Web application**.
3. في **Authorized redirect URIs** ضع: `https://<عنوان-الـWorker>/auth/google/callback`
4. انسخ **Client ID** و**Client secret** كسرّين في GitHub باسم `GOOGLE_CLIENT_ID` و`GOOGLE_CLIENT_SECRET`، ثم شغّل **Build APK**.

الدخول يتم في متصفح النظام (Google تمنعه داخل WebView) ثم يعود إلى التطبيق عبر الرابط العميق `nmaai://auth` برمز لمرة واحدة محمي بـ PKCE.

## الهيكل

```
www/       التطبيق: الواجهة (app.js) + الاتصال بالنماذج (providers.js)
worker/    الخادم الوسيط والحسابات (Cloudflare Worker + D1)
scripts/   ترقيع Android manifest في CI
tests/     اختبارات: الاتصال، الخادم الوسيط، والواجهة بمتصفح Chrome
ml/        تجربة منفصلة: مصنّف مشاعر عربي بـ Python (ليس جزءًا من التطبيق)
.github/   نشر الخادم الوسيط وبناء APK تلقائيًا
```

## للمطوّر

```bash
node tests/providers.test.js        # طبقة الاتصال
node tests/worker.test.js           # الخادم الوسيط
python tests/ui-smoke/run.py        # الواجهة بـ Chrome بدون شاشة + صور
```
