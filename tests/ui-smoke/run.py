"""اختبار واجهة التطبيق بمتصفح Chrome بدون شاشة عبر بروتوكول DevTools (مكتبة بايثون القياسية فقط).

يشغّل خادمًا وهميًا، ثم يفتح السيناريوهات في harness.html، وينتظر اكتمالها فعليًا، ويتحقق من النتائج،
ويلتقط صورًا بحجم هاتف.        الاستخدام:  python tests/ui-smoke/run.py [مجلد_الصور]
"""
import base64
import hashlib
import json
import os
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SHOTS = sys.argv[1] if len(sys.argv) > 1 else "/tmp/ui-shots"
SERVER_PORT, CDP_PORT = 8765, 9333
CHROME = os.environ.get("CHROME", "google-chrome")


class WS:
    """عميل WebSocket بسيط يكفي لـ CDP."""

    def __init__(self, url):
        host, rest = url[5:].split("/", 1)
        h, p = host.split(":")
        self.s = socket.create_connection((h, int(p)), timeout=30)
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall((f"GET /{rest} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                        f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            buf += self.s.recv(1)
        assert b" 101 " in buf.split(b"\r\n")[0], buf
        self.id = 0

    def _recv(self, n):
        d = b""
        while len(d) < n:
            c = self.s.recv(n - len(d))
            if not c:
                raise EOFError
            d += c
        return d

    def _read_msg(self):
        data = b""
        while True:
            b1, b2 = self._recv(2)
            op, ln = b1 & 0x0F, b2 & 0x7F
            if ln == 126:
                ln = struct.unpack(">H", self._recv(2))[0]
            elif ln == 127:
                ln = struct.unpack(">Q", self._recv(8))[0]
            payload = self._recv(ln)
            data += payload
            if b1 & 0x80:
                return op, data

    def call(self, method, **params):
        self.id += 1
        mid = self.id
        raw = json.dumps({"id": mid, "method": method, "params": params}).encode()
        mask = os.urandom(4)
        hdr = bytes([0x81])
        if len(raw) < 126:
            hdr += bytes([0x80 | len(raw)])
        elif len(raw) < 65536:
            hdr += bytes([0x80 | 126]) + struct.pack(">H", len(raw))
        else:
            hdr += bytes([0x80 | 127]) + struct.pack(">Q", len(raw))
        self.s.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(raw)))
        while True:
            op, data = self._read_msg()
            if op != 1:
                continue
            msg = json.loads(data)
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(msg["error"])
                return msg.get("result", {})


def wait_http(url, tries=60):
    for _ in range(tries):
        try:
            return urllib.request.urlopen(url, timeout=2).read()
        except Exception:
            time.sleep(0.25)
    raise RuntimeError("لا استجابة من " + url)


def main():
    os.makedirs(SHOTS, exist_ok=True)
    server = subprocess.Popen(["node", os.path.join(ROOT, "tests", "ui-smoke", "serve.js"), str(SERVER_PORT)],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    profile = tempfile.mkdtemp()
    chrome = subprocess.Popen([CHROME, "--headless", "--no-sandbox", "--disable-gpu", "--hide-scrollbars",
                               f"--remote-debugging-port={CDP_PORT}", f"--user-data-dir={profile}", "about:blank"],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    failed = 0
    try:
        wait_http(f"http://localhost:{SERVER_PORT}/www/index.html")
        targets = json.loads(wait_http(f"http://127.0.0.1:{CDP_PORT}/json"))
        ws = WS([t for t in targets if t["type"] == "page"][0]["webSocketDebuggerUrl"])
        ws.call("Page.enable")
        ws.call("Emulation.setDeviceMetricsOverride", width=390, height=844, deviceScaleFactor=2, mobile=True)

        def run(scn, theme="auto", shot=None):
            ws.call("Page.navigate", url=f"http://localhost:{SERVER_PORT}/tests/ui-smoke/harness.html?s={scn}&theme={theme}")
            for _ in range(600):  # حتى 60 ثانية حقيقية
                time.sleep(0.1)
                r = ws.call("Runtime.evaluate", expression="document.title==='done'&&document.getElementById('out').textContent",
                            returnByValue=True)["result"].get("value")
                if r:
                    break
            else:
                part = str(ws.call("Runtime.evaluate", expression="JSON.stringify(results)", returnByValue=True))[:1500]
                return {"exception": "انتهت المهلة", "partial": part}
            if shot:
                time.sleep(0.4)
                img = ws.call("Page.captureScreenshot", format="png")["data"]
                with open(os.path.join(SHOTS, shot), "wb") as fh:
                    fh.write(base64.b64decode(img))
            return json.loads(r[len("RESULTS:"):])

        for scn in (os.environ.get("SCN", "").split() or ("onboarding", "builtin", "chat", "error", "regen", "settings", "sidebar", "attach", "auth", "features", "brain")):
            res = run(scn, shot=f"{scn}.png")
            bad = [k for k, v in res.items() if v is False or k == "exception"]
            print(("✘" if bad else "✔"), scn, json.dumps(res, ensure_ascii=False))
            failed += bool(bad)
        run("chat", theme="dark", shot="chat-dark.png")
        print("الصور في", SHOTS)
    finally:
        chrome.terminate()
        server.terminate()
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
