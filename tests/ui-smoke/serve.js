// خادم محلي للاختبار: يخدم ملفات المشروع + يحاكي واجهة OpenAI المتوافقة (/api/v1) بالبث.
// التشغيل: node tests/ui-smoke/serve.js [port]
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const PORT = Number(process.argv[2] || 8765);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json" };

const REPLY = [
  "## مرحبًا بك\n\n",
  "هذا **رد تجريبي** من خادم وهمي، فيه `كود` مضمّن ورابط [مثال](https://example.com).\n\n",
  "- نقطة أولى\n- نقطة ثانية\n\n",
  "1. خطوة أولى\n2. خطوة ثانية\n\n",
  "| الاسم | القيمة |\n|---|---|\n| أ | 1 |\n| ب | 2 |\n\n",
  "> اقتباس قصير\n\n",
  "```python\ndef hello():\n    print(\"hi\")\n```\n\n",
  "| المدينة | الوصف الطويل للمدينة | عدد السكان | ملاحظات إضافية |\n|---|---|---|---|\n| الرياض | عاصمة المملكة وأكبر مدنها | 7000000 | مركز اقتصادي وإداري مهم |\n| جدة | مدينة ساحلية على البحر الأحمر | 4000000 | بوابة الحرمين الشريفين |\n\n",
  "![صورة](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==)\n\n",
  "![شعار حقيقي](https://example.com/logo.png)\n\n",
  "English line: *works* in mixed text <b>not bold</b>.\n",
].join("");

let lastBody = null, lastImg = null, authMode = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/_authmode") { authMode = url.searchParams.get("on") === "1"; res.writeHead(200); return res.end("ok"); }
  if (url.pathname === "/api/health") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, service: "mock", providers: 3, auth: authMode, google: authMode })); }
  const bearer = (req.headers["authorization"] || "").replace(/^Bearer\s+/i, "");
  const J = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); return res.end(JSON.stringify(obj)); };
  if (url.pathname.startsWith("/api/auth/")) {
    let raw = ""; for await (const c of req) raw += c;
    const b = raw ? JSON.parse(raw) : {}, act = url.pathname.slice(10);
    const mkUser = email => ({ id: "u-" + email, email, name: b.name || "علي أحمد" });
    if (act === "signup") return b.email === "taken@x.com" ? J(409, { error: { message: "هذا البريد مسجّل مسبقًا. سجّل الدخول." } }) : J(201, { token: "tok-" + b.email, user: mkUser(b.email) });
    if (act === "login") return b.password === "wrong-pass" ? J(401, { error: { message: "البريد أو كلمة المرور غير صحيحة." } }) : J(200, { token: "tok-" + b.email, user: mkUser(b.email) });
    if (act === "google/exchange") return b.code && b.verifier && b.verifier.length === 43 ? J(200, { token: "tok-g@x.com", user: { id: "u-g@x.com", email: "g@x.com", name: "سارة", google: true } }) : J(401, { error: { message: "انتهت صلاحية رمز الدخول. حاول مرة أخرى." } });
    if (act === "profile") return bearer.startsWith("tok-") ? J(200, { user: { id: "u-" + bearer.slice(4), email: bearer.slice(4), name: b.name, google: bearer === "tok-g@x.com" } }) : J(401, { error: { message: "انتهت الجلسة" } });
    if (act === "me" && bearer === "tok-g@x.com") return J(200, { user: { id: "u-g@x.com", email: "g@x.com", name: "سارة", google: true } });
    if (act === "me") return bearer.startsWith("tok-") ? J(200, { user: { id: "u-" + bearer.slice(4), email: bearer.slice(4), name: "علي أحمد" } }) : J(401, { error: { message: "انتهت الجلسة" } });
    if (act === "delete") return !bearer.startsWith("tok-") ? J(401, { error: { message: "انتهت الجلسة" } }) : (b.password === "pass-1234" || (b.confirm === true && bearer === "tok-g@x.com")) ? J(200, { ok: true }) : J(403, { error: { message: "كلمة المرور غير صحيحة." } });
    return J(404, { error: { message: "no" } });
  }
  const protectedPath = /^\/api\/v1\/(chat\/completions|images\/generations|audio\/transcriptions)$/.test(url.pathname);
  if (authMode && protectedPath && !bearer.startsWith("tok-")) return J(401, { error: { message: "سجّل الدخول للمتابعة." } });
  if (url.pathname === "/api/v1/models") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ data: [{ id: "mock-model" }, { id: "mock-big" }, { id: "whisper-x" }] }));
  }
  if (url.pathname === "/api/v1/audio/transcriptions" && req.method === "POST") {
    let n = 0; for await (const c of req) n += c.length;
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ text: n > 800 ? "مرحبا من الصوت" : "" }));
  }
  if (url.pathname === "/api/v1/images/generations" && req.method === "POST") {
    let b = ""; for await (const c of req) b += c; lastImg = JSON.parse(b);
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ image: "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC", mime: "image/png" }));
  }
  if (url.pathname === "/api/_lastimg") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(lastImg)); }
  if (url.pathname === "/api/_last") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(lastBody)); }
  if (url.pathname === "/api/v1/chat/completions" && req.method === "POST") {
    let body = ""; for await (const c of req) body += c;
    const j = JSON.parse(body); lastBody = j;
    const lc = j.messages[j.messages.length - 1].content, last = typeof lc === "string" ? lc : lc.map(p => p.text || "").join(" ");
    if (/خطأ/.test(last)) { res.writeHead(429, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "rate" } })); }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (let i = 0; i < REPLY.length; i += 14) {
      res.write("data: " + JSON.stringify({ choices: [{ delta: { content: REPLY.slice(i, i + 14) } }] }) + "\n\n");
      await sleep(8);
    }
    return res.end("data: [DONE]\n\n");
  }
  let p = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
}).listen(PORT, () => console.log("ui-smoke server on http://localhost:" + PORT));
