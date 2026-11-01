"""معالجة النصوص العربية: تنظيف + توحيد الحروف + حذف الإيموجي.

مهم: تصنيفات مجموعة البيانات مستخرجة أصلًا من الإيموجي (😍 = إيجابي، 😢 = سلبي)،
لذلك نحذف الإيموجي تمامًا قبل التدريب. إبقاؤه يجعل النموذج "يغشّ" ويعطي دقة وهمية.
"""
import re

_URL = re.compile(r"https?://\S+|www\.\S+")
_MENTION = re.compile(r"@\w+")
_DIACRITICS = re.compile(r"[ؗ-ًؚ-ْٰـ]")  # تشكيل + تطويل
_KEEP = re.compile(r"[^ء-ي a-zA-Z0-9]")  # أي شيء غير عربي/لاتيني/رقم (يشمل الإيموجي)
_REPEAT = re.compile(r"(.)\1{2,}")
_SPACES = re.compile(r"\s+")


def normalize(text: str) -> str:
    text = _URL.sub(" ", text)
    text = _MENTION.sub(" ", text)
    text = text.replace("#", " ").replace("_", " ")
    text = text.replace("…", " ")
    text = _DIACRITICS.sub("", text)
    text = re.sub("[إأآٱ]", "ا", text)
    text = text.replace("ى", "ي").replace("ة", "ه").replace("ؤ", "و").replace("ئ", "ي")
    text = _KEEP.sub(" ", text)
    text = _REPEAT.sub(r"\1\1", text)  # "حلوووو" -> "حلوو"
    text = _SPACES.sub(" ", text).strip().lower()
    return text
