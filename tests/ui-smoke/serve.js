// خادم محلي للاختبار: يخدم ملفات المشروع + يحاكي واجهة OpenAI المتوافقة (/api/v1) بالبث.
// التشغيل: node tests/ui-smoke/serve.js [port]
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const PORT = Number(process.argv[2] || 8765);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };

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

// دماغ المالك: معالج الخادم الحقيقي فوق GitHub وهمي
const gh = require("../fake-github.js")("me/x", "tok"), realFetch = globalThis.fetch;
globalThis.fetch = (u, i) => String(u).startsWith("https://api.github.com/") ? gh.handle(u, i) : realFetch(u, i);
const brainMod = import(require("url").pathToFileURL(path.join(ROOT, "worker", "src", "brain.js")).href);
let ownerEmail = "";

let lastBody = null, lastImg = null, authMode = false, tokN = 0, expireAll = false;
const users = new Map(), docs = new Map(), mails = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/_authmode") { authMode = url.searchParams.get("on") === "1"; res.writeHead(200); return res.end("ok"); }
  if (url.pathname === "/api/health") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, service: "mock", providers: 3, auth: authMode, google: authMode, fb: authMode ? { apiKey: "test-key", projectId: "p" } : null })); }
  const bearer = (req.headers["authorization"] || "").replace(/^Bearer\s+/i, "");
  const J = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); return res.end(JSON.stringify(obj)); };
  const body = async () => { let raw = ""; for await (const c of req) raw += c; try { return raw ? JSON.parse(raw) : {}; } catch (e) { return {}; } };
  const FBE = (code, m) => J(code, { error: { code, message: m } });
  const userOf = tok => { const m = /^fb-(.+?)-\d+$/.exec(tok || ""); return m ? [...users.values()].find(u => u.uid === m[1]) : null; };
  const tokFor = u => "fb-" + u.uid + "-" + (++tokN);
  const sess = u => ({ idToken: tokFor(u), refreshToken: "rt-" + u.uid, expiresIn: "3600", localId: u.uid, email: u.email, displayName: u.name });
  // اختبار: هوك للتحكم بحالة Firebase الوهمية
  if (url.pathname === "/api/_fb") {
    const q = url.searchParams;
    if (q.get("verify")) { const u = users.get(q.get("verify")); if (u) u.verified = true; }
    if (q.get("reset")) { users.clear(); docs.clear(); mails.length = 0; }
    if (q.get("expire")) expireAll = q.get("expire") === "1";
    if (q.get("seed")) { const [uid, id, title, updated, text] = q.get("seed").split("|"); if (!docs.has(uid)) docs.set(uid, new Map()); docs.get(uid).set(id, { title: { stringValue: title }, updated: { integerValue: updated }, data: { stringValue: JSON.stringify([{ role: "user", content: text }, { role: "assistant", content: "رد " + text }]) } }); }
    if (q.get("unseed")) { const [uid, id] = q.get("unseed").split("|"); docs.get(uid) && docs.get(uid).delete(id); }
    return J(200, { mails, users: [...users.values()].map(u => ({ email: u.email, uid: u.uid, verified: u.verified })), docs: Object.fromEntries([...docs].map(([k, v]) => [k, Object.fromEntries([...v].map(([id, f]) => [id, { title: f.title.stringValue, updated: f.updated.integerValue, data: f.data.stringValue }]))])) });
  }
  if (url.pathname.startsWith("/fbmock/identity/")) {
    const act = url.pathname.slice(17), b = await body();
    if (act === "signUp") {
      if (users.has(b.email)) return FBE(400, "EMAIL_EXISTS");
      const u = { uid: "u" + (users.size + 1) + Math.abs([...b.email].reduce((h, c) => h * 31 + c.charCodeAt(0) | 0, 7)), email: b.email, password: b.password, name: "", verified: false };
      users.set(b.email, u); return J(200, sess(u));
    }
    if (act === "signInWithPassword") { const u = users.get(b.email); return !u || u.password !== b.password ? FBE(400, "INVALID_LOGIN_CREDENTIALS") : J(200, sess(u)); }
    const u = act === "sendOobCode" && b.requestType === "PASSWORD_RESET" ? users.get(b.email) || { email: b.email } : userOf(b.idToken);
    if (act === "sendOobCode") { if (b.requestType === "PASSWORD_RESET") { mails.push({ type: "reset", email: b.email }); return u.uid ? J(200, { email: b.email }) : FBE(400, "EMAIL_NOT_FOUND"); } if (!u) return FBE(400, "INVALID_ID_TOKEN"); mails.push({ type: "verify", email: u.email }); return J(200, { email: u.email }); }
    if (!u || expireAll) return FBE(400, "INVALID_ID_TOKEN");
    if (act === "lookup") return J(200, { users: [{ localId: u.uid, email: u.email, displayName: u.name, emailVerified: u.verified, providerUserInfo: u.google ? [{ providerId: "google.com" }] : [] }] });
    if (act === "update") { if (b.displayName != null) u.name = b.displayName; return J(200, { displayName: u.name }); }
    if (act === "delete") { users.delete(u.email); docs.delete(u.uid); return J(200, {}); }
    return FBE(404, "NOT_FOUND");
  }
  if (url.pathname === "/fbmock/secure") {
    const raw = await new Promise(r => { let x = ""; req.on("data", c => x += c); req.on("end", () => r(x)); });
    const rt = new URLSearchParams(raw).get("refresh_token") || "", u = [...users.values()].find(x => "rt-" + x.uid === rt);
    return !u || expireAll ? FBE(400, "INVALID_REFRESH_TOKEN") : J(200, { id_token: tokFor(u), refresh_token: rt, expires_in: "3600", user_id: u.uid });
  }
  if (url.pathname.startsWith("/fbmock/fs/")) {
    const m = /^\/fbmock\/fs\/users\/([^/]+)\/chats(?:\/(.+))?$/.exec(url.pathname);
    const u = userOf(bearer);
    if (!m || !u || u.uid !== decodeURIComponent(m[1])) return FBE(403, "PERMISSION_DENIED");
    const col = docs.get(u.uid) || docs.set(u.uid, new Map()).get(u.uid), nameOf = id => "projects/p/databases/(default)/documents/users/" + u.uid + "/chats/" + id;
    if (!m[2] && req.method === "GET") return J(200, { documents: [...col].map(([id, f]) => ({ name: nameOf(id), fields: f })) });
    const id = decodeURIComponent(m[2] || "");
    if (req.method === "PATCH") { const b = await body(); col.set(id, b.fields); return J(200, { name: nameOf(id), fields: b.fields }); }
    if (req.method === "DELETE") { if (!col.has(id)) return FBE(404, "NOT_FOUND"); col.delete(id); return J(200, {}); }
    return FBE(405, "no");
  }
  if (url.pathname.startsWith("/api/auth/")) {
    const b = await body(), act = url.pathname.slice(10);
    if (act === "google/exchange") {
      if (!(b.code && b.verifier && b.verifier.length === 43)) return J(401, { error: { message: "انتهت صلاحية رمز الدخول. حاول مرة أخرى." } });
      let u = users.get("g@x.com"); if (!u) { u = { uid: "ugoogle", email: "g@x.com", name: "سارة", verified: true, google: true, password: "" }; users.set("g@x.com", u); }
      return J(200, { idToken: tokFor(u), refreshToken: "rt-" + u.uid, expiresIn: "3600", uid: u.uid, email: u.email, name: u.name, emailVerified: true });
    }
    return J(404, { error: { message: "no" } });
  }
  if (url.pathname === "/api/_owner") { if (url.searchParams.has("email")) ownerEmail = url.searchParams.get("email"); const ed = url.searchParams.get("edit"); if (ed) { const [p, c] = ed.split("|"); gh.edit(p, c || null); } return J(200, { files: gh.ref ? gh.files() : {}, commits: gh.commits.size }); }
  if (url.pathname.startsWith("/api/v1/brain")) {
    const u = userOf(bearer); if (!u || expireAll) return J(401, { error: { message: "سجّل الدخول للمتابعة." } });
    let raw = ""; for await (const c of req) raw += c;
    const real = new URL("http://x" + url.pathname.slice(4) + url.search), mod = await brainMod;
    const r = await mod.handleBrain(new Request(real, { method: req.method, body: raw || undefined }), { BRAIN_TOKEN: "tok", BRAIN_REPO: "me/x", OWNER_EMAIL: ownerEmail }, real, { email: u.email, emailVerified: u.verified }, {});
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") }); return res.end(await r.text());
  }
  const protectedPath = /^\/api\/v1\/(chat\/completions|images\/generations|audio\/transcriptions)$/.test(url.pathname);
  if (authMode && protectedPath) {
    const u = userOf(bearer);
    if (!u || expireAll) return J(401, { error: { message: "سجّل الدخول للمتابعة." } });
    if (!u.verified) return J(403, { error: { message: "فعّل بريدك الإلكتروني أولًا للمتابعة." } });
  }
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
    if (/خطأ/.test(last)) { res.writeHead(429, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "الخدمة المجانية مشغولة الآن. حاول بعد دقيقة." } })); }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (let i = 0; i < REPLY.length; i += 14) {
      res.write("data: " + JSON.stringify({ choices: [{ delta: { content: REPLY.slice(i, i + 14) } }] }) + "\n\n");
      await sleep(8);
    }
    if (j.search) res.write("data: " + JSON.stringify({ nma: { sources: [{ title: "example.com", url: "https://example.com/a" }, { title: "test.org", url: "https://test.org/b" }] } }) + "\n\n");
    return res.end("data: [DONE]\n\n");
  }
  if (url.pathname === "/www/index.html") {
    const inject = `<script>(function(){var f=window.fetch;window.fetch=function(u,o){var s=String(u);
s=s.replace(/^https:\\/\\/identitytoolkit\\.googleapis\\.com\\/v1\\/accounts:/,"/fbmock/identity/").replace(/^https:\\/\\/securetoken\\.googleapis\\.com\\/v1\\/token/,"/fbmock/secure").replace(/^https:\\/\\/firestore\\.googleapis\\.com\\/v1\\/projects\\/[^/]+\\/databases\\/\\(default\\)\\/documents\\//,"/fbmock/fs/");
return f.call(this,s,o)}})()</script>`;
    const html = fs.readFileSync(path.join(ROOT, "www", "index.html"), "utf8").replace("<script src=\"config.js\">", inject + "<script src=\"config.js\">");
    res.writeHead(200, { "content-type": TYPES[".html"] }); return res.end(html);
  }
  let p = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
}).listen(PORT, () => console.log("ui-smoke server on http://localhost:" + PORT));
