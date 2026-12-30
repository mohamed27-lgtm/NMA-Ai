"""مُرمِّز بالحروف (char-level): كل حرف رقم. مناسب للعربية في البداية لأنه لا يحتاج قواميس ولا مكتبات.
لاحقًا يمكن استبداله بـ BPE ليحمل كل رمز كلمة أو جزء كلمة (فيتضاعف ما يراه النموذج في نفس السياق)."""
import json
import re
from collections import Counter, defaultdict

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


# ---------------------------------------------------------------- BPE من الصفر
_PRE = re.compile(r" ?[^\s]+|\s")       # كلمة مع مسافة سابقة اختيارية، أو أي فراغ منفرد (يغطي كل النص بلا فقد)
# v2 (للنص والكود معًا، على طريقة GPT-2): الحروف والأرقام والرموز والفراغات مجموعات منفصلة،
# والمسافات المتتالية (المسافة البادئة في الكود) مجموعة واحدة فتصير رمزًا واحدًا بعد التدريب.
_PRE2 = re.compile(r" ?[^\W\d_]+| ?\d{1,3}| ?_+| ?[^\s\w]+|\s+(?!\S)|\s+")
UNK_CH = "\ufffd"
# حروف تبقى في المفردات دائمًا مهما ندرت: كل ASCII المطبوع (ضروري للكود) والسطر الجديد والجدولة
ALWAYS = [chr(i) for i in range(32, 127)] + ["\n", "\t"]


def pretokenize(text, pre="v1"):
    return (_PRE2 if pre == "v2" else _PRE).findall(text)


class BPETokenizer:
    """Byte-Pair Encoding على مستوى الحروف: يدمج الأزواج الأكثر تكرارًا فتصير الكلمات الشائعة رمزًا واحدًا.
    لذلك يرى النموذج سياقًا أطول بنفس عدد الرموز. الترميز عكوس تمامًا لأي نص (الحروف النادرة تصير UNK فقط)."""

    def __init__(self, alphabet, merges, pre="v1"):
        self.pre = pre
        self.alphabet = list(alphabet)
        self.merges = [tuple(m) for m in merges]
        self.rank = {m: i for i, m in enumerate(self.merges)}
        self.tokens = [UNK_CH] + self.alphabet
        seen = set(self.tokens)
        for a, b in self.merges:
            if a + b not in seen:
                seen.add(a + b); self.tokens.append(a + b)
        self.index = {t: i for i, t in enumerate(self.tokens)}
        self._alpha = set(self.alphabet)
        self._cache = {}

    @classmethod
    def train(cls, text, vocab_size=1500, min_count=3, min_pair=2):
        cnt = Counter(text)
        alphabet = sorted((c for c, n in cnt.items() if n >= min_count and c != UNK_CH), key=lambda c: (-cnt[c], c))
        alpha = set(alphabet)
        freq = Counter(pretokenize(text))
        words = [[[c if c in alpha else UNK_CH for c in w], n] for w, n in freq.items()]
        pairs, where = Counter(), defaultdict(set)
        for wi, (syms, n) in enumerate(words):
            for pr in zip(syms, syms[1:]):
                pairs[pr] += n; where[pr].add(wi)
        merges, have = [], set([UNK_CH] + alphabet)
        while len(have) < vocab_size and pairs:
            best, bc = max(pairs.items(), key=lambda kv: (kv[1], kv[0]))
            if bc < min_pair:
                break
            merges.append(best); have.add(best[0] + best[1])
            for wi in list(where.pop(best, ())):
                syms, n = words[wi]
                for pr in zip(syms, syms[1:]):
                    pairs[pr] -= n
                    if pairs[pr] <= 0: del pairs[pr]
                out, i = [], 0
                while i < len(syms):
                    if i + 1 < len(syms) and syms[i] == best[0] and syms[i + 1] == best[1]:
                        out.append(best[0] + best[1]); i += 2
                    else:
                        out.append(syms[i]); i += 1
                words[wi][0] = out
                for pr in zip(out, out[1:]):
                    pairs[pr] += n; where[pr].add(wi)
            pairs.pop(best, None)
        return cls(alphabet, merges)

    @classmethod
    def train_fast(cls, word_counts, char_counts, vocab_size=16000, min_count=20, min_pair=2, pre="v2", log=None):
        """نفس خوارزمية BPE لكن بكومة (heap) بدل البحث عن الأكبر في كل دمج، فيصلح لمفردات كبيرة ونص بمئات الميغابايتات.
        word_counts: {كلمة بعد pretokenize: تكرارها}. عند التعادل يُختار الزوج الأصغر ترتيبًا (حتمي)."""
        import heapq
        keep = {c for c, n in char_counts.items() if n >= min_count and c != UNK_CH} | set(ALWAYS)
        alphabet = sorted(keep, key=lambda c: (-char_counts.get(c, 0), c))
        alpha = set(alphabet)
        words = [[[c if c in alpha else UNK_CH for c in w], n] for w, n in word_counts.items()]
        pairs, where = Counter(), defaultdict(set)
        for wi, (syms, n) in enumerate(words):
            for pr in zip(syms, syms[1:]):
                pairs[pr] += n; where[pr].add(wi)
        heap = [(-c, pr) for pr, c in pairs.items()]; heapq.heapify(heap)
        merges, have = [], set([UNK_CH] + alphabet)
        while len(have) < vocab_size and heap:
            c, best = heapq.heappop(heap)
            if pairs.get(best, 0) != -c:              # قيمة قديمة في الكومة
                continue
            if -c < min_pair:
                break
            merges.append(best); have.add(best[0] + best[1]); touched = set()
            for wi in list(where.pop(best, ())):
                syms, n = words[wi]
                for pr in zip(syms, syms[1:]):
                    pairs[pr] -= n; touched.add(pr)
                out, i = [], 0
                while i < len(syms):
                    if i + 1 < len(syms) and syms[i] == best[0] and syms[i + 1] == best[1]:
                        out.append(best[0] + best[1]); i += 2
                    else:
                        out.append(syms[i]); i += 1
                words[wi][0] = out
                for pr in zip(out, out[1:]):
                    pairs[pr] += n; where[pr].add(wi); touched.add(pr)
            pairs.pop(best, None)
            for pr in touched:
                v = pairs.get(pr, 0)
                if v > 0: heapq.heappush(heap, (-v, pr))
                elif pr in pairs: del pairs[pr]
            if log and len(merges) % 2000 == 0: log(f"BPE: {len(merges)} دمج")
        return cls(alphabet, merges, pre)

    def _word(self, w):
        r = self._cache.get(w)
        if r is not None:
            return r
        syms = [c if c in self._alpha else UNK_CH for c in w]
        while len(syms) > 1:
            best, br = None, None
            for pr in zip(syms, syms[1:]):
                k = self.rank.get(pr)
                if k is not None and (br is None or k < br):
                    best, br = pr, k
            if best is None:
                break
            out, i = [], 0
            while i < len(syms):
                if i + 1 < len(syms) and syms[i] == best[0] and syms[i + 1] == best[1]:
                    out.append(best[0] + best[1]); i += 2
                else:
                    out.append(syms[i]); i += 1
            syms = out
        r = [self.index[t] for t in syms]
        if len(self._cache) < 2000000:
            self._cache[w] = r
        return r

    def encode(self, s):
        out = []
        for w in pretokenize(s, self.pre):
            out.extend(self._word(w))
        return out

    def decode(self, ids):
        return "".join(self.tokens[i] if 0 <= i < len(self.tokens) else UNK_CH for i in ids)

    @property
    def size(self):
        return len(self.tokens)

    def to_json(self):
        return json.dumps({"type": "bpe", "pre": self.pre, "alphabet": self.alphabet, "merges": [list(m) for m in self.merges]}, ensure_ascii=False)

    @classmethod
    def from_json(cls, s):
        d = json.loads(s) if isinstance(s, str) else s
        return cls(d["alphabet"], d["merges"], d.get("pre", "v1"))


def load_tokenizer(s):
    """يقرأ مُرمِّزًا محفوظًا: قائمة = حروف (قديم)، وقاموس type=bpe."""
    d = json.loads(s)
    return BPETokenizer.from_json(d) if isinstance(d, dict) and d.get("type") == "bpe" else CharTokenizer(d)
