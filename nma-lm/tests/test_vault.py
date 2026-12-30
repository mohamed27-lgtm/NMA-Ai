"""الخزنة: التشفير، واكتشاف أي عبث، والرفع الآمن إلى GitHub (وهمي)، ورفض المستودع العام. python -m unittest tests/test_vault.py"""
import io, os, sys, tempfile, unittest
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path.insert(0, HERE)
import vault as V


class TestCrypto(unittest.TestCase):
    def setUp(self):
        self.k = V.parse_key(V.keygen())

    def rt(self, data):
        e, o = io.BytesIO(), io.BytesIO(); V.encrypt_stream(self.k, io.BytesIO(data), e)
        V.decrypt_stream(self.k, io.BytesIO(e.getvalue()), o); return e.getvalue(), o.getvalue()

    def test_roundtrip_sizes(self):
        for n in (0, 1, V.CHUNK - 1, V.CHUNK, V.CHUNK + 1, 2 * V.CHUNK + 5):
            data = os.urandom(n); enc, out = self.rt(data)
            self.assertEqual(out, data, n); self.assertNotIn(data[:64], enc) if n >= 64 else None

    def test_same_input_different_output(self):
        a, _ = self.rt(b"x" * 1000); b, _ = self.rt(b"x" * 1000); self.assertNotEqual(a, b)

    def fails(self, enc, key=None):
        with self.assertRaises(V.VaultError): V.decrypt_stream(key or self.k, io.BytesIO(enc), io.BytesIO())

    def test_tamper_truncate_extend_reorder_wrongkey(self):
        enc, _ = self.rt(os.urandom(2 * V.CHUNK + 100)); h, c = V.HEADER.size, V.CHUNK + 16
        flip = bytearray(enc); flip[h + 10] ^= 1; self.fails(bytes(flip))                  # تعديل بايت
        hdr = bytearray(enc); hdr[10] ^= 1; self.fails(bytes(hdr))                          # تعديل الرأس
        self.fails(enc[:h + 2 * c])                                                         # حذف القطعة الأخيرة بالضبط
        self.fails(enc[:-1]); self.fails(enc + b"\x00" * 16)                                # قطع أو إضافة
        self.fails(enc[:h] + enc[h + c:h + 2 * c] + enc[h:h + c] + enc[h + 2 * c:])         # تبديل ترتيب القطع
        self.fails(enc, V.parse_key(V.keygen())); self.fails(b"not a vault file")

    def test_keys(self):
        self.assertEqual(len(self.k), 32); self.assertEqual(len(V.fingerprint(self.k)), 12)
        for bad in ("", "abc", "nbk1_", "nbk1_" + "A" * 10, "sk-" + "A" * 43): self.assertRaises(V.VaultError, V.parse_key, bad)

    def test_failed_decrypt_leaves_no_file(self):
        with tempfile.TemporaryDirectory() as d:
            s = os.path.join(d, "s"); open(s, "wb").write(os.urandom(5000)); V.encrypt_file(self.k, s, s + ".nbv")
            b = bytearray(open(s + ".nbv", "rb").read()); b[-3] ^= 1; open(s + ".nbv", "wb").write(bytes(b))
            self.assertRaises(V.VaultError, V.decrypt_file, self.k, s + ".nbv", os.path.join(d, "out"))
            self.assertEqual(sorted(os.listdir(d)), ["s", "s.nbv"])


class Resp:
    def __init__(self, code, js=None, content=b""):
        self.status_code, self._js, self.content, self.text = code, js, content, str(js)
    def json(self): return self._js
    def iter_content(self, n): yield self.content
    def __enter__(self): return self
    def __exit__(self, *a): pass


class FakeReleases:
    """GitHub Releases في الذاكرة."""
    def __init__(self, private=True):
        self.private, self.rel, self.assets, self.n, self.fail_upload_after = private, None, {}, 0, None
    def request(self, method, url, headers=None, params=None, json=None, data=None, **kw):
        assert headers["Authorization"] == "Bearer TOKEN"
        if url.endswith("/repos/me/brain") and method == "GET": return Resp(200, {"private": self.private})
        if url.endswith("/releases/tags/vault"): return Resp(200, self.rel) if self.rel else Resp(404, {})
        if url.endswith("/releases") and method == "POST": self.rel = {"id": 1}; return Resp(201, self.rel)
        if "/releases/1/assets" in url and method == "GET":
            l = sorted(self.assets.values(), key=lambda a: a["id"]); p = params["page"]; return Resp(200, l[(p - 1) * 100:p * 100])
        if url.startswith(V.UP) and method == "POST":
            if self.fail_upload_after is not None:
                if self.fail_upload_after == 0: raise ConnectionError("انقطع الاتصال")
                self.fail_upload_after -= 1
            self.n += 1; body = data.read(); a = {"id": self.n, "name": params["name"], "size": len(body), "updated_at": "t", "url": f"asset/{self.n}", "body": body}
            self.assets[self.n] = a; return Resp(201, a)
        if "/releases/assets/" in url:
            i = int(url.rsplit("/", 1)[1])
            if method == "DELETE": del self.assets[i]; return Resp(204)
            if method == "PATCH": self.assets[i]["name"] = json["name"]; return Resp(200, self.assets[i])
        if url.startswith("asset/"): return Resp(200, content=self.assets[int(url.split("/")[1])]["body"])
        return Resp(404, {})


class TestGitHub(unittest.TestCase):
    def setUp(self):
        self.k, self.fake, self.d = V.parse_key(V.keygen()), FakeReleases(), tempfile.mkdtemp()
        self.gh = lambda: V.GitHub("me/brain", "TOKEN", self.fake)

    def file(self, n, size):
        p = os.path.join(self.d, n); open(p, "wb").write(os.urandom(size)); return p

    def test_push_pull_replace(self):
        p = self.file("last.pt", 10000); V.push(self.gh(), self.k, p, "run-last.pt")
        self.assertEqual([a["name"] for a in self.fake.assets.values()], ["run-last.pt.nbv"])
        self.assertNotIn(open(p, "rb").read()[:100], b"".join(a["body"] for a in self.fake.assets.values()))     # لا شيء غير مشفّر
        q = self.file("new.pt", 20000); V.push(self.gh(), self.k, q, "run-last.pt")
        self.assertEqual(len(self.fake.assets), 1)
        V.pull(self.gh(), self.k, "run-last.pt", os.path.join(self.d, "back")); self.assertEqual(open(os.path.join(self.d, "back"), "rb").read(), open(q, "rb").read())
        self.assertEqual([e["name"] for e in V.listing(self.gh())], ["run-last.pt"])

    def test_split_into_parts(self):
        old, V.PART = V.PART, 3000
        try:
            p = self.file("big", 10000); V.push(self.gh(), self.k, p, "big")
            names = sorted(a["name"] for a in self.fake.assets.values()); self.assertEqual(names, [f"big.nbv.{i:03d}of004" for i in range(4)])
            V.pull(self.gh(), self.k, "big", os.path.join(self.d, "o")); self.assertEqual(open(os.path.join(self.d, "o"), "rb").read(), open(p, "rb").read())
            del self.fake.assets[min(self.fake.assets)]
            self.assertRaises(V.VaultError, V.pull, self.gh(), self.k, "big", os.path.join(self.d, "o2"))
            V.PART = 10**9; V.push(self.gh(), self.k, p, "big")                           # نسخة بجزء واحد تحذف الأجزاء القديمة
            self.assertEqual(sorted(a["name"] for a in self.fake.assets.values()), ["big.nbv"])
        finally: V.PART = old

    def test_interrupted_upload_keeps_old_copy(self):
        p = self.file("a", 5000); V.push(self.gh(), self.k, p, "m"); before = open(p, "rb").read()
        old, V.PART = V.PART, 2000
        try:
            self.fake.fail_upload_after = 1
            self.assertRaises(ConnectionError, V.push, self.gh(), self.k, self.file("b", 9000), "m")
        finally: V.PART = old
        self.assertEqual([a["name"] for a in self.fake.assets.values()], ["m.nbv"])          # بلا بقايا
        V.pull(self.gh(), self.k, "m", os.path.join(self.d, "o")); self.assertEqual(open(os.path.join(self.d, "o"), "rb").read(), before)

    def test_public_repo_refused(self):
        self.fake.private = False; p = self.file("x", 100)
        for f in (lambda: V.push(self.gh(), self.k, p, "x"), lambda: V.pull(self.gh(), self.k, "x", p), lambda: V.listing(self.gh())):
            with self.assertRaises(V.VaultError) as c: f()
            self.assertIn("عام", str(c.exception))
        self.assertEqual(self.fake.assets, {})

    def test_bad_names(self):
        self.assertEqual(V.safe_name("../../etc/pass wd"), "pass-wd"); self.assertRaises(V.VaultError, V.safe_name, "..")


if __name__ == "__main__":
    unittest.main()
