"""يُشغَّل في CI بعد `cap add android`: يضيف أذونات الميكروفون والكاميرا والرابط العميق nmaai://auth
(للعودة من تسجيل الدخول بـ Google). آمن للتشغيل أكثر من مرة."""
import sys

path = sys.argv[1]
s = open(path, encoding="utf-8").read()

for perm in ("RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS", "CAMERA"):
    tag = '<uses-permission android:name="android.permission.%s" />' % perm
    if "android.permission." + perm not in s:
        s = s.replace("<application", tag + "\n    <application", 1)

if "android.hardware.camera" not in s:
    s = s.replace("<application", '<uses-feature android:name="android.hardware.camera" android:required="false" />\n    <application', 1)

if 'android:scheme="nmaai"' not in s:
    flt = (
        "\n            <intent-filter>\n"
        '                <action android:name="android.intent.action.VIEW" />\n'
        '                <category android:name="android.intent.category.DEFAULT" />\n'
        '                <category android:name="android.intent.category.BROWSABLE" />\n'
        '                <data android:scheme="nmaai" android:host="auth" />\n'
        "            </intent-filter>\n        "
    )
    i = s.index("</activity>")
    s = s[:i] + flt + s[i:]

if "android.intent.action.TTS_SERVICE" not in s:       # أندرويد 11+: السماح برؤية محرك النطق
    s = s.replace("<application", "<queries>\n        <intent><action android:name=\"android.intent.action.TTS_SERVICE\" /></intent>\n    </queries>\n    <application", 1)

open(path, "w", encoding="utf-8").write(s)
print("manifest patched")
