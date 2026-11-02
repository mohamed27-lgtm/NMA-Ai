"""مُرمِّز بالحروف (char-level): كل حرف رقم. مناسب للعربية في البداية لأنه لا يحتاج قواميس ولا مكتبات.
لاحقًا يمكن استبداله بـ BPE ليحمل كل رمز كلمة أو جزء كلمة (فيتضاعف ما يراه النموذج في نفس السياق)."""
import json
from collections import Counter

UNK = 0   # الحروف النادرة أو غير المعروفة


class CharTokenizer:
    def __init__(self, chars):
        self.chars = list(chars)                       # chars[0] هو UNK
        self.index = {c: i for i, c in enumerate(self.chars)}

    @classmethod
    def build(cls, text, min_count=3):
        cnt = Counter(text)
        keep = sorted((c for c, n in cnt.items() if n >= min_count), key=lambda c: (-cnt[c], c))
        return cls(["�"] + keep)

    def encode(self, s):
        g = self.index.get
        return [g(c, UNK) for c in s]

    def decode(self, ids):
        return "".join(self.chars[i] if 0 <= i < len(self.chars) else "�" for i in ids)

    @property
    def size(self):
        return len(self.chars)

    def to_json(self):
        return json.dumps(self.chars, ensure_ascii=False)

    @classmethod
    def from_json(cls, s):
        return cls(json.loads(s))
