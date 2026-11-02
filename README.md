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
| `ANTHROPIC_API_KEY` | (اختياري) مفتاح Claude: يُستعمل لتحليل الصور أولًا |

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

## الحسابات والمزامنة (Firebase)

الحسابات عبر **Firebase Authentication** والمحادثات تتزامن بين الأجهزة عبر **Firestore**. لا شيء من هذا يظهر للمستخدم كإعدادات تقنية؛ تُضبط مرة واحدة هنا:

1. في https://console.firebase.google.com افتح مشروعك ← **Authentication** ← **Sign-in method** ← فعّل **Email/Password** و**Google**.
2. **Firestore Database** ← أنشئ قاعدة بيانات (Production mode) ← تبويب **Rules** ← الصق محتوى `firestore.rules` ← **Publish**.
3. **Project settings** ← **General**: انسخ **Project ID** و**Web API Key**، وأضفهما كسرّين في GitHub باسم `FIREBASE_PROJECT_ID` و`FIREBASE_API_KEY`.
4. (للدخول بـ Google) في **Authentication** ← **Sign-in method** ← **Google** ← **Web SDK configuration** انسخ **Web client ID** و**Web client secret** كسرّين `GOOGLE_CLIENT_ID` و`GOOGLE_CLIENT_SECRET`. ثم في https://console.cloud.google.com/apis/credentials افتح عميل OAuth نفسه (Web client) وأضف في **Authorized redirect URIs**: `https://<عنوان-الـWorker>/auth/google/callback`.
5. شغّل **Build APK**.

السلوك: إنشاء حساب بالبريد ← رسالة تفعيل ← لا تعمل الخدمة قبل التفعيل. استعادة كلمة المرور من شاشة الدخول. الخادم الوسيط يتحقق من رمز Firebase (توقيع RS256 ومشروعك وصلاحيته) ويحسب حد الاستخدام لكل مستخدم. إن لم تُضبط أسرار Firebase يعمل التطبيق بلا حسابات (وبلا مزامنة).

الدخول بـ Google يتم في متصفح النظام (Google تمنعه داخل WebView) ثم يعود إلى التطبيق عبر الرابط العميق `nmaai://auth` برمز مشفّر لمرة واحدة محمي بـ PKCE، دون تخزين شيء في الخادم.

## الهيكل

```
www/       التطبيق: الواجهة (app.js) + النماذج (providers.js) + Firebase (firebase.js)
firestore.rules   قواعد أمان Firestore (الصقها في لوحة Firebase)
worker/    الخادم الوسيط والتحقق من Firebase (Cloudflare Worker)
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
