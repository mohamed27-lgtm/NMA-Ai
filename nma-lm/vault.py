"""خزنة نبراس: تشفير البيانات والأوزان قبل خروجها من الجهاز، ورفعها إلى Releases في المستودع الخاص nibras-brain.

    python vault.py keygen                     # مفتاح جديد. احفظه في مكانين آمنين. ضياعه = ضياع كل شيء
    python vault.py encrypt ملف ملف.nbv         # والمفتاح في المتغير NIBRAS_KEY
    python vault.py decrypt ملف.nbv ملف
    python vault.py push runs/small/last.pt    # يشفّر ثم يرفع (يحتاج BRAIN_TOKEN)
    python vault.py pull last.pt runs/small/last.pt
    python vault.py list

التشفير: AES-256-GCM على قطع من 4 ميغابايت، بمفتاح فرعي لكل ملف (HKDF-SHA256 مع ملح عشوائي).
كل قطعة مرقّمة، والأخيرة معلَّمة، فأي تعديل أو حذف أو إعادة ترتيب أو قطع للملف يُكتشف عند الفك.
المفتاح لا يُكتب في أي ملف ولا يُرفع أبدًا. ويرفض الرفع إن كان المستودع عامًا."""
import argparse, base64, hashlib, json, os, re, struct, sys, tempfile

MAGIC, VERSION, CHUNK = b"NBRV", 1, 4 << 20
HEADER = struct.Struct(">4sB32sI")                 # magic, version, salt, chunk
PART = 1900 << 20                                  # أقصى حجم لملف في Releases هو 2 GiB: نقسّم قبله
KEY_PREFIX = "nbk1_"


class VaultError(Exception):
    pass


# ---------------------------------------------------------------- المفتاح
def keygen():
    return KEY_PREFIX + base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("=")


def parse_key(s):
    s = (s or "").strip()
    if not s.startswith(KEY_PREFIX): raise VaultError("المفتاح غير صالح: يجب أن يبدأ بـ " + KEY_PREFIX)
    try: k = base64.urlsafe_b64decode(s[len(KEY_PREFIX):] + "=" * (-len(s[len(KEY_PREFIX):]) % 4))
    except Exception: raise VaultError("المفتاح غير صالح")
    if len(k) != 32: raise VaultError("المفتاح غير صالح: الطول خاطئ")
    return k


def key_from_env():
    k = os.environ.get("NIBRAS_KEY")
    if not k: raise VaultError("ضع المفتاح في المتغير NIBRAS_KEY (في Kaggle: Add-ons ← Secrets)")
    return parse_key(k)


def fingerprint(key):
    """بصمة قصيرة تعرف بها أي مفتاح استُعمل، دون كشفه."""
    return hashlib.sha256(b"nibras-fp" + key).hexdigest()[:12]


# ---------------------------------------------------------------- التشفير
def _aead(key, salt):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    from cryptography.hazmat.primitives import hashes
    return AESGCM(HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=b"nibras-vault-v1").derive(key))


def _nonce(i, last):
    return i.to_bytes(11, "big") + (b"\x01" if last else b"\x00")


def encrypt_stream(key, src, dst):
    salt = os.urandom(32); header = HEADER.pack(MAGIC, VERSION, salt, CHUNK)
    aead = _aead(key, salt); dst.write(header)
    i, cur = 0, src.read(CHUNK)
    while True:
        nxt = src.read(CHUNK)
        last = not nxt
        dst.write(aead.encrypt(_nonce(i, last), cur, header))
        if last: break
        i, cur = i + 1, nxt


def decrypt_stream(key, src, dst):
    from cryptography.exceptions import InvalidTag
    header = src.read(HEADER.size)
    if len(header) != HEADER.size: raise VaultError("ليس ملف خزنة")
    magic, ver, salt, chunk = HEADER.unpack(header)
    if magic != MAGIC: raise VaultError("ليس ملف خزنة")
    if ver != VERSION: raise VaultError(f"إصدار غير مدعوم {ver}")
    if not 0 < chunk <= 64 << 20: raise VaultError("رأس الملف تالف")
    aead, i, size = _aead(key, salt), 0, chunk + 16
    cur = src.read(size)
    while True:
        nxt = src.read(size)
        last = not nxt
        if not cur and not last: raise VaultError("الملف تالف")
        try:
            dst.write(aead.decrypt(_nonce(i, last), cur, header))
        except InvalidTag:
            raise VaultError("فشل الفك: المفتاح خاطئ، أو الملف ناقص أو معدَّل") from None
        if last: return
        if len(cur) != size: raise VaultError("الملف تالف")
        i, cur = i + 1, nxt


def encrypt_file(key, src, dst):
    with open(src, "rb") as s, open(dst + ".tmp", "wb") as d: encrypt_stream(key, s, d)
    os.replace(dst + ".tmp", dst)


def decrypt_file(key, src, dst):
    """يكتب الناتج إلى ملف مؤقت ثم يعيد تسميته، فلا يبقى ملف ناقص إن فشل الفك."""
    os.makedirs(os.path.dirname(os.path.abspath(dst)), exist_ok=True)
    try:
        with open(src, "rb") as s, open(dst + ".tmp", "wb") as d: decrypt_stream(key, s, d)
    except BaseException:
        if os.path.exists(dst + ".tmp"): os.remove(dst + ".tmp")
        raise
    os.replace(dst + ".tmp", dst)


# ---------------------------------------------------------------- GitHub Releases
API, UP = "https://api.github.com", "https://uploads.github.com"
TAG = "vault"


class GitHub:
    def __init__(self, repo=None, token=None, session=None):
        import requests
        self.repo = repo or os.environ.get("BRAIN_REPO", "mohamed27-lgtm/nibras-brain")
        self.token = token or os.environ.get("BRAIN_TOKEN")
        if not self.token: raise VaultError("ضع رمز GitHub في المتغير BRAIN_TOKEN")
        self.s = session or requests.Session()
        self.h = {"Authorization": "Bearer " + self.token, "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "nibras-vault"}
        self._rel = None

    def _r(self, method, url, ok=(200, 201, 204), **kw):
        r = self.s.request(method, url, headers={**self.h, **kw.pop("headers", {})}, timeout=kw.pop("timeout", 120), **kw)
        if r.status_code in ok: return r
        if r.status_code == 401: raise VaultError("رمز GitHub غير صالح أو انتهت صلاحيته")
        if r.status_code in (403, 404): raise VaultError(f"لا صلاحية على {self.repo} (يحتاج الرمز Contents: Read and write)")
        raise VaultError(f"GitHub أعاد {r.status_code}: {r.text[:200]}")

    def check_private(self):
        if self._r("GET", f"{API}/repos/{self.repo}").json().get("private") is not True:
            raise VaultError(f"المستودع {self.repo} عام! اجعله خاصًا أولًا، فلن أرفع إليه شيئًا وهو مكشوف.")

    def release(self, create=False):
        if self._rel: return self._rel
        r = self._r("GET", f"{API}/repos/{self.repo}/releases/tags/{TAG}", ok=(200, 404))
        if r.status_code == 200: self._rel = r.json(); return self._rel
        if not create: return None
        self._rel = self._r("POST", f"{API}/repos/{self.repo}/releases", json={"tag_name": TAG, "name": "خزنة نبراس (مشفّرة)", "body": "ملفات مشفّرة. لا تُفتح إلا بمفتاح المالك.", "draft": False, "prerelease": True}).json()
        return self._rel

    def assets(self):
        rel = self.release()
        if not rel: return []
        out, page = [], 1
        while True:
            r = self._r("GET", f"{API}/repos/{self.repo}/releases/{rel['id']}/assets", params={"per_page": 100, "page": page}).json()
            out += r
            if len(r) < 100: return out
            page += 1

    def upload(self, path, name, label=""):
        rel = self.release(create=True)
        with open(path, "rb") as f:
            return self._r("POST", f"{UP}/repos/{self.repo}/releases/{rel['id']}/assets", params={"name": name, "label": label[:200]},
                    headers={"Content-Type": "application/octet-stream", "Content-Length": str(os.path.getsize(path))}, data=f, timeout=3600).json()

    def rename(self, asset, name):
        self._r("PATCH", f"{API}/repos/{self.repo}/releases/assets/{asset['id']}", json={"name": name})

    def delete(self, name):
        for a in self.assets():
            if a["name"] == name: self._r("DELETE", f"{API}/repos/{self.repo}/releases/assets/{a['id']}")

    def download(self, asset, path):
        with self._r("GET", asset["url"], headers={"Accept": "application/octet-stream"}, stream=True, timeout=3600) as r, open(path, "wb") as f:
            for b in r.iter_content(1 << 20): f.write(b)


def safe_name(name):
    n = "".join(c if c.isalnum() or c in "-_." else "-" for c in os.path.basename(name)).strip(".-")
    if not n: raise VaultError("اسم غير صالح")
    return n[:180]


def push(gh, key, src, name=None, note=""):
    """يشفّر src ثم يرفعه (مقسّمًا إن تجاوز 1.9 GiB). يعيد اسم الملف في الخزنة."""
    gh.check_private()
    name = safe_name(name or src)
    with tempfile.TemporaryDirectory() as tmp:
        enc = os.path.join(tmp, "x.nbv"); encrypt_file(key, src, enc)
        total = os.path.getsize(enc)
        parts, tag = max(1, -(-total // PART)), os.urandom(4).hex()
        up = []                                               # نرفع بأسماء مؤقتة أولًا: إن انقطع الرفع تبقى النسخة القديمة سليمة
        try:
            with open(enc, "rb") as f:
                for i in range(parts):
                    part = os.path.join(tmp, "p"); open(part, "wb").write(f.read(PART))
                    final = f"{name}.nbv" if parts == 1 else f"{name}.nbv.{i:03d}of{parts:03d}"
                    up.append((gh.upload(part, f"{name}.up-{tag}.{i:03d}", label=note[:60] if i == 0 else ""), final))
        except BaseException:
            for a, _ in up:
                try: gh._r("DELETE", f"{API}/repos/{gh.repo}/releases/assets/{a['id']}")
                except Exception: pass
            raise
        cur = gh.assets(); old = owned_names(name, [x["name"] for x in cur]); mine = {u["id"] for u, _ in up}
        for a in cur:                                         # الآن فقط نحذف النسخة القديمة (أيًّا كان عدد أجزائها)
            if a["name"] in old and a["id"] not in mine: gh._r("DELETE", f"{API}/repos/{gh.repo}/releases/assets/{a['id']}")
        for a, final in up: gh.rename(a, final)
    return name


def owned_names(name, names):
    one, many = name + ".nbv", re.compile(re.escape(name) + r"\.nbv\.\d{3}of\d{3}")
    return {n for n in names if n == one or many.fullmatch(n)}


def parts_of(name, assets):
    many = re.compile(re.escape(name) + r"\.nbv\.(\d{3})of(\d{3})")
    multi = sorted((a for a in assets if many.fullmatch(a["name"])), key=lambda a: a["name"])
    if multi:
        want = int(many.fullmatch(multi[0]["name"]).group(2))
        if len(multi) != want or any(int(many.fullmatch(a["name"]).group(2)) != want for a in multi):
            raise VaultError(f"الخزنة ناقصة: {len(multi)} من {want} أجزاء لـ {name}")
        return multi
    return [a for a in assets if a["name"] == name + ".nbv"]


def pull(gh, key, name, dst):
    gh.check_private()
    name = safe_name(name)
    parts = parts_of(name, gh.assets())
    if not parts: raise VaultError(f"لا يوجد {name} في الخزنة")
    with tempfile.TemporaryDirectory() as tmp:
        enc = os.path.join(tmp, "x.nbv")
        with open(enc, "wb") as out:
            for a in parts:
                p = os.path.join(tmp, "p"); gh.download(a, p)
                with open(p, "rb") as f:
                    for b in iter(lambda: f.read(1 << 20), b""): out.write(b)
        decrypt_file(key, enc, dst)
    return dst


def listing(gh):
    gh.check_private()
    out = {}
    for a in gh.assets():
        if ".up-" in a["name"]: continue                      # رفع لم يكتمل
        base = a["name"].split(".nbv")[0]
        e = out.setdefault(base, {"name": base, "bytes": 0, "parts": 0, "updated": a["updated_at"]}); e["bytes"] += a["size"]; e["parts"] += 1
        e["updated"] = max(e["updated"], a["updated_at"])
    return sorted(out.values(), key=lambda e: e["name"])


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""): h.update(b)
    return h.hexdigest()


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("keygen"); sp.add_parser("list"); sp.add_parser("fingerprint")
    for c in ("encrypt", "decrypt"):
        p = sp.add_parser(c); p.add_argument("src"); p.add_argument("dst")
    p = sp.add_parser("push"); p.add_argument("src"); p.add_argument("--name"); p.add_argument("--note", default="")
    p = sp.add_parser("pull"); p.add_argument("name"); p.add_argument("dst")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "keygen":
            k = keygen()
            print(k); print(f"\nالبصمة: {fingerprint(parse_key(k))}\nاحفظ هذا المفتاح في مكانين آمنين (مدير كلمات السر + ورقة). لا تضعه في أي مستودع.\nمن يملكه يقرأ كل شيء، ومن يضيّعه يضيّع كل شيء.", file=sys.stderr)
        elif a.cmd == "fingerprint": print(fingerprint(key_from_env()))
        elif a.cmd == "encrypt": encrypt_file(key_from_env(), a.src, a.dst)
        elif a.cmd == "decrypt": decrypt_file(key_from_env(), a.src, a.dst)
        elif a.cmd == "push": print("رُفع:", push(GitHub(), key_from_env(), a.src, a.name, a.note))
        elif a.cmd == "pull": print("نُزّل:", pull(GitHub(), key_from_env(), a.name, a.dst))
        elif a.cmd == "list":
            for e in listing(GitHub()): print(f"{e['name']:40} {e['bytes'] / 1e6:9.1f} MB  {e['parts']} جزء  {e['updated']}")
    except VaultError as e:
        print("خطأ:", e, file=sys.stderr); return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
