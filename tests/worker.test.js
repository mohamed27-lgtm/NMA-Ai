// اختبار الخادم الوسيط بتبديل fetch بخوادم وهمية. التشغيل: node tests/worker.test.js
const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");

const calls = [];
let googleReply = () => new Response("{}", { status: 400 });
const idToken = claims => "h." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".s";
let behavior = {};
const realFetch = globalThis.fetch;

function sse(text) { return new Response("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\ndata: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } }); }
const modelsOf = ids => new Response(JSON.stringify({ data: ids.map(id => ({ id })) }), { status: 200 });

// المزوّدون الوهميون: behavior[provider] = { models, chat } حيث chat دالة (req) => Response
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), body = typeof init.body === "string" ? JSON.parse(init.body) : null;
  if (u.includes("oauth2.googleapis.com/token")) { calls.push({ prov: "google", url: u, form: String(init.body) }); return googleReply(); }
  const prov = u.includes("groq.com") ? "groq" : u.includes("googleapis.com") ? "gemini" : u.includes("openrouter.ai") ? "openrouter" : "?";
  calls.push({ prov, url: u, auth: (init.headers || {}).authorization, body });
  const b = behavior[prov];
  if (!b) return new Response("{}", { status: 500 });
  if (u.endsWith("/audio/transcriptions")) return b.stt ? b.stt(init.body) : new Response("{}", { status: 500 });
  if (u.endsWith("/models")) return b.models ? modelsOf(b.models) : new Response("{}", { status: 401 });
  return b.chat(body);
};


// D1 وهمية بالذاكرة تدعم الاستعلامات التي يستخدمها الخادم فقط
function fakeDB() {
  const users = new Map(), meta = new Map(), codes = new Map();
  const stmt = sql => ({
    a: [], bind(...a) { this.a = a; return this; },
    async first() {
      if (sql.includes("FROM meta")) return meta.has(this.a[0]) ? { v: meta.get(this.a[0]) } : null;
      if (sql.includes("WHERE email")) { for (const u of users.values()) if (u.email === this.a[0]) return { ...u }; return null; }
      if (sql.includes("FROM codes")) { const c = codes.get(this.a[0]); return c ? { ...c } : null; }
      if (sql.includes("WHERE id")) { const u = users.get(this.a[0]); return u ? { id: u.id, email: u.email, name: u.name, hash: u.hash } : null; }
      throw new Error("sql? " + sql);
    },
    async run() {
      if (sql.startsWith("CREATE")) return {};
      if (sql.startsWith("INSERT OR IGNORE INTO meta")) { if (!meta.has(this.a[0])) meta.set(this.a[0], this.a[1]); return {}; }
      if (sql.startsWith("INSERT INTO users")) {
        const [id, email, name, salt, hash, created] = this.a;
        for (const u of users.values()) if (u.email === email) throw new Error("UNIQUE constraint failed: users.email");
        users.set(id, { id, email, name, salt, hash, created }); return {};
      }
      if (sql.startsWith("INSERT INTO codes")) { const [code, uid, ch, exp] = this.a; codes.set(code, { code, uid, ch, exp }); return {}; }
      if (sql.startsWith("DELETE FROM codes WHERE code")) { codes.delete(this.a[0]); return {}; }
      if (sql.startsWith("DELETE FROM codes WHERE exp")) { for (const [k, v] of codes) if (v.exp < this.a[0]) codes.delete(k); return {}; }
      if (sql.startsWith("UPDATE users SET name")) { const u = users.get(this.a[1]); if (u) u.name = this.a[0]; return {}; }
      if (sql.startsWith("DELETE FROM users")) { users.delete(this.a[0]); return {}; }
      throw new Error("sql? " + sql);
    },
  });
  return { users, codes, prepare: stmt, async batch(list) { for (const x of list) await x.run(); return []; } };
}

const ENV = { GROQ_API_KEY: "gsk_SECRET1", GEMINI_API_KEY: "AIza_SECRET2", OPENROUTER_API_KEY: "sk-or-SECRET3" };
let n = 0;
const req = (body, ip, method = "POST", p = "/v1/chat/completions") =>
  new Request("https://proxy.test" + p, { method, headers: { "content-type": "application/json", "cf-connecting-ip": ip || "9.9." + (++n) }, body: method === "POST" ? JSON.stringify(body) : undefined });
const msgs = [{ role: "user", content: "مرحبا" }];

let pass = 0, n0 = 0;
async function t(name, fn) {
  calls.length = 0;
  try { await fn(); pass++; console.log("  ✔", name); }
  catch (e) { console.log("  ✘", name, "\n    ", e && e.stack || e); process.exitCode = 1; }
}

(async () => {
  const { handle } = await import(pathToFileURL(path.join(__dirname, "..", "worker", "src", "index.js")).href);
  console.log("اختبارات الخادم الوسيط:");

  await t("CORS preflight و /health و /v1/models (نموذج افتراضي واحد)", async () => {
    const o = await handle(new Request("https://proxy.test/v1/chat/completions", { method: "OPTIONS" }), ENV);
    assert.strictEqual(o.status, 204); assert.strictEqual(o.headers.get("access-control-allow-origin"), "*");
    const h = await (await handle(req(null, null, "GET", "/health"), ENV)).json(); assert.strictEqual(h.providers, 3);
    const m = await (await handle(req(null, null, "GET", "/v1/models"), ENV)).json(); assert.strictEqual(m.data[0].id, "nma-auto");
  });

  await t("يستخدم Groq أولًا ويختار نموذجه من القائمة الحية، والمفتاح يذهب للمزوّد فقط", async () => {
    behavior = { groq: { models: ["whisper-large-v3", "openai/gpt-oss-120b", "llama-3.3-70b"], chat: b => sse("أهلا " + b.model) } };
    const r = await handle(req({ messages: msgs, model: "ignored-by-proxy", max_tokens: 99999, temperature: 9 }), ENV);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get("x-nma-upstream"), "groq");
    assert.ok((await r.text()).includes("أهلا openai/gpt-oss-120b"));
    const chat = calls.find(c => c.body && c.body.messages);
    assert.strictEqual(chat.auth, "Bearer gsk_SECRET1");
    assert.strictEqual(chat.body.model, "openai/gpt-oss-120b");     // وليس "ignored-by-proxy"
    assert.strictEqual(chat.body.max_tokens, 2000);                  // مقيَّد بالحد
    assert.strictEqual(chat.body.temperature, 1.5);
    assert.strictEqual(chat.body.stream, true);
  });

  await t("429 من Groq -> ينتقل إلى Gemini (يستبعد lite ويرفض غير gemini)", async () => {
    behavior = {
      groq: { models: ["openai/gpt-oss-120b"], chat: () => new Response("{}", { status: 429 }) },
      gemini: { models: ["models/gemini-3.5-flash-lite", "models/gemini-3.5-flash", "models/gemma-4-31b", "models/gemini-embedding-2"], chat: b => sse("من gemini " + b.model) },
    };
    const r = await handle(req({ messages: msgs }), ENV);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get("x-nma-upstream"), "gemini");
    assert.ok((await r.text()).includes("gemini-3.5-flash"));
    assert.strictEqual(calls.filter(c => c.body && c.body.messages).pop().auth, "Bearer AIza_SECRET2");
  });

  await t("فشل Groq (500) وGemini (مفتاح مرفوض 401) -> OpenRouter بنموذج :free فقط", async () => {
    behavior = {
      groq: { models: ["x"], chat: () => new Response("oops", { status: 500 }) },
      gemini: { models: null, chat: () => new Response("{}", { status: 401 }) },
      openrouter: { models: ["a/paid", "google/gemma-4-31b-it:free"], chat: b => sse("or " + b.model) },
    };
    const r = await handle(req({ messages: msgs }), ENV);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get("x-nma-upstream"), "openrouter");
    assert.ok((await r.text()).includes("google/gemma-4-31b-it:free"));
  });

  await t("الجميع مشغول -> 429 | الجميع معطّل -> 503 | بلا مفاتيح -> 503", async () => {
    const busy = () => new Response("{}", { status: 429 });
    behavior = { groq: { models: ["g"], chat: busy }, gemini: { models: ["models/gemini-x-flash"], chat: busy }, openrouter: { models: ["z:free"], chat: busy } };
    let r = await handle(req({ messages: msgs }), ENV); assert.strictEqual(r.status, 429);
    behavior = {}; r = await handle(req({ messages: msgs }), ENV); assert.strictEqual(r.status, 503);
    r = await handle(req({ messages: msgs }), {}); assert.strictEqual(r.status, 503);
    assert.ok((await r.json()).error.message.length > 5);
  });

  await t("التحقق من المدخلات: JSON خاطئ، رسائل مفقودة، دور غير صالح، حجم زائد", async () => {
    const bad = (body, st) => handle(req(body), ENV).then(r => assert.strictEqual(r.status, st));
    await bad({}, 400); await bad({ messages: [] }, 400); await bad({ messages: [{ role: "tool", content: "x" }] }, 400);
    await bad({ messages: [{ role: "user", content: "ا".repeat(65000) }] }, 413);
    await bad({ messages: Array(61).fill(msgs[0]) }, 413);
    const r = await handle(new Request("https://proxy.test/v1/chat/completions", { method: "POST", headers: { "cf-connecting-ip": "5.5.5.5" }, body: "{not json" }), ENV);
    assert.strictEqual(r.status, 400);
    assert.strictEqual((await handle(req(null, null, "GET", "/nope"), ENV)).status, 404);
  });

  const IMG = "data:image/jpeg;base64," + "QUJD".repeat(50);
  const vmsg = (n = 1, extra = []) => [{ role: "user", content: [{ type: "text", text: "ما هذا؟" }, ...Array(n).fill({ type: "image_url", image_url: { url: IMG } }), ...extra] }];

  await t("صورة: تُوجَّه إلى Gemini أولًا (نموذج flash) وتصل الأجزاء منقّاة", async () => {
    behavior = {
      groq: { models: ["openai/gpt-oss-120b"], chat: () => sse("لا") },
      gemini: { models: ["models/gemini-3.5-flash"], chat: b => sse("رأيت صورة") },
    };
    const r = await handle(req({ messages: vmsg(2) }), ENV);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get("x-nma-upstream"), "gemini");
    const chat = calls.find(c => c.body && c.body.messages);
    assert.strictEqual(chat.prov, "gemini");
    const parts = chat.body.messages[0].content;
    assert.strictEqual(parts.filter(p => p.type === "image_url").length, 2);
    assert.strictEqual(parts[0].type, "text");
  });

  await t("صورة: عند فشل Gemini يستخدم Groq نموذج رؤية فقط، ويتخطى Groq إن لم يوجد", async () => {
    let r;
    behavior = {
      gemini: { models: ["models/gemini-3.5-flash"], chat: () => new Response("{}", { status: 500 }) },
      groq: { models: ["openai/gpt-oss-120b"], chat: () => sse("no") },
      openrouter: { models: ["a/b:free", "google/gemma-4-31b-it:free"], chat: b => sse("or " + b.model) },
    };
    r = await handle(req({ messages: vmsg() }), ENV);
    assert.strictEqual(r.headers.get("x-nma-upstream"), "openrouter");
    assert.ok((await r.text()).includes("gemma"));
    behavior = {
      gemini: { models: ["models/gemini-3.5-flash"], chat: () => new Response("{}", { status: 429 }) },
      groq: { models: ["openai/gpt-oss-120b", "meta-llama/llama-4-scout-17b-16e-instruct"], chat: b => sse("groq " + b.model) },
    };
    r = await handle(req({ messages: vmsg() }), ENV);
    assert.strictEqual(r.headers.get("x-nma-upstream"), "groq");
    assert.ok((await r.text()).includes("llama-4-scout"));
  });

  await t("صورة: رفض الصيغ الخطرة والمبالغ فيها (رابط خارجي، svg، كثرة الصور، حجم زائد، صورة من المساعد)", async () => {
    const bad = (messages, st) => handle(req({ messages }), ENV).then(r => assert.strictEqual(r.status, st));
    await bad([{ role: "user", content: [{ type: "image_url", image_url: { url: "https://evil.test/x.png" } }] }], 400);
    await bad([{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/svg+xml;base64,QUJD" } }] }], 400);
    await bad([{ role: "user", content: [{ type: "file", file: "x" }] }], 400);
    await bad([{ role: "assistant", content: [{ type: "text", text: "x" }] }], 400);
    await bad(vmsg(4), 413);
    await bad([{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64," + "A".repeat(1500001) } }] }], 413);
  });

  await t("الصوت: يحوّل التسجيل إلى نص عبر Groq Whisper ويرفض الصيغ والأحجام الخاطئة", async () => {
    let seen;
    behavior = { groq: { stt: fd => { seen = fd; return new Response(JSON.stringify({ text: " مرحبا بكم " }), { status: 200 }); } } };
    const aud = (type, n, ip) => new Request("https://proxy.test/v1/audio/transcriptions?lang=ar", { method: "POST", headers: { "content-type": type, "cf-connecting-ip": ip || "3.3." + (++n0) }, body: new Uint8Array(n) });
    let r = await handle(aud("audio/webm;codecs=opus", 5000), ENV);
    assert.strictEqual(r.status, 200); assert.strictEqual((await r.json()).text, "مرحبا بكم");
    assert.strictEqual(seen.get("model"), "whisper-large-v3-turbo"); assert.strictEqual(seen.get("language"), "ar");
    assert.strictEqual(calls[0].auth, "Bearer gsk_SECRET1");
    assert.strictEqual((await handle(aud("text/plain", 5000), ENV)).status, 400);
    assert.strictEqual((await handle(aud("audio/webm", 100), ENV)).status, 400);
    assert.strictEqual((await handle(aud("audio/webm", 3000000), ENV)).status, 413);
    assert.strictEqual((await handle(aud("audio/webm", 5000), {})).status, 503);
    behavior = { groq: { stt: () => new Response("{}", { status: 429 }) } };
    assert.strictEqual((await handle(aud("audio/webm", 5000), ENV)).status, 429);
  });

  await t("الرسم: يستدعي FLUX ويُرجع base64، ويرفض الفارغ والطويل، ويحدّ المعدّل، ويعالج الأخطاء", async () => {
    let args;
    const ai = { run: async (m, a) => { args = { m, a }; return { image: "QUJD" }; } };
    const post = (b, ip, env) => handle(new Request("https://proxy.test/v1/images/generations", { method: "POST", headers: { "cf-connecting-ip": ip, "content-type": "application/json" }, body: JSON.stringify(b) }), env || { ...ENV, AI: ai });
    let r = await post({ prompt: "a red cat" }, "4.4.4.1");
    assert.strictEqual(r.status, 200); assert.deepStrictEqual(await r.json(), { image: "QUJD", mime: "image/jpeg" });
    assert.ok(/flux-1-schnell/.test(args.m)); assert.strictEqual(args.a.prompt, "a red cat");
    assert.strictEqual((await post({ prompt: " " }, "4.4.4.2")).status, 400);
    assert.strictEqual((await post({ prompt: "x".repeat(601) }, "4.4.4.3")).status, 413);
    assert.strictEqual((await post({ prompt: "x" }, "4.4.4.4", ENV)).status, 503);
    assert.strictEqual((await post({ prompt: "x" }, "4.4.4.5", { AI: { run: async () => { throw new Error("NSFW content flagged"); } } })).status, 400);
    assert.strictEqual((await post({ prompt: "x" }, "4.4.4.6", { AI: { run: async () => { throw new Error("daily neurons limit"); } } })).status, 429);
    assert.strictEqual((await post({ prompt: "x" }, "4.4.4.7", { AI: { run: async () => ({}) } })).status, 503);
    let last; for (let i = 0; i < 5; i++) last = await post({ prompt: "x" }, "4.4.4.9");
    assert.strictEqual(last.status, 429);
  });

  await t("الحسابات: تسجيل ودخول وجلسة وحذف، ولا تُخزَّن كلمة المرور نصًا", async () => {
    const DB = fakeDB(), E = { ...ENV, DB };
    const call = (path, body, token, ip, method = "POST") => handle(new Request("https://proxy.test" + path, {
      method, headers: { "content-type": "application/json", "cf-connecting-ip": ip || "6.6." + (++n0), ...(token ? { authorization: "Bearer " + token } : {}) }, body: method === "POST" ? JSON.stringify(body || {}) : undefined }), E);
    assert.strictEqual((await (await handle(req(null, null, "GET", "/health"), E)).json()).auth, true);
    // تحقق من المدخلات
    assert.strictEqual((await call("/auth/signup", { name: "", email: "a@b.co", password: "12345678" })).status, 400);
    assert.strictEqual((await call("/auth/signup", { name: "علي", email: "bad", password: "12345678" })).status, 400);
    assert.strictEqual((await call("/auth/signup", { name: "علي", email: "a@b.co", password: "123" })).status, 400);
    // تسجيل ناجح (البريد يُحوَّل لأحرف صغيرة)
    let r = await call("/auth/signup", { name: "علي", email: "Ali@Test.com", password: "كلمة-سرية-قوية" });
    assert.strictEqual(r.status, 201); const su = await r.json();
    assert.ok(su.token.startsWith("v1.")); assert.strictEqual(su.user.email, "ali@test.com");
    const stored = [...DB.users.values()][0];
    assert.ok(!JSON.stringify(stored).includes("كلمة-سرية-قوية")); assert.ok(stored.hash.length > 30 && stored.salt.length > 10);
    // تكرار البريد
    assert.strictEqual((await call("/auth/signup", { name: "x", email: "ali@test.com", password: "12345678" })).status, 409);
    // دخول
    assert.strictEqual((await call("/auth/login", { email: "ali@test.com", password: "خطأ-خطأ-خطأ" })).status, 401);
    assert.strictEqual((await call("/auth/login", { email: "no@test.com", password: "12345678" })).status, 401);
    r = await call("/auth/login", { email: " ALI@test.com ", password: "كلمة-سرية-قوية" });
    assert.strictEqual(r.status, 200); const li = await r.json();
    // الجلسة
    assert.strictEqual((await (await call("/auth/me", null, li.token, null, "GET")).json()).user.name, "علي");
    assert.strictEqual((await call("/auth/me", null, "v1.x.y", null, "GET")).status, 401);
    assert.strictEqual((await call("/auth/me", null, li.token.slice(0, -3) + "AAA", null, "GET")).status, 401);   // توقيع معدّل
    // المسارات المحمية
    behavior = { groq: { models: ["openai/gpt-oss-120b"], chat: () => sse("مرحبا") } };
    const chat = token => handle(req({ messages: msgs }, "2.2.2." + (++n0)).clone(), E) && handle(new Request("https://proxy.test/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "2.2.2." + (++n0), ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify({ messages: msgs }) }), E);
    assert.strictEqual((await chat(null)).status, 401);
    assert.strictEqual((await chat("v1.bad.sig")).status, 401);
    assert.strictEqual((await chat(li.token)).status, 200);
    // حذف الحساب: كلمة مرور خاطئة ترفض، الصحيحة تحذف وتُبطل الجلسة
    assert.strictEqual((await call("/auth/delete", { password: "غلط-غلط-غلط" }, li.token)).status, 403);
    assert.strictEqual((await call("/auth/delete", { password: "كلمة-سرية-قوية" }, li.token)).status, 200);
    assert.strictEqual(DB.users.size, 0);
    assert.strictEqual((await chat(li.token)).status, 401);
  });

  await t("الحسابات: تقييد محاولات الدخول المتكررة", async () => {
    const E = { ...ENV, DB: fakeDB() };
    const login = () => handle(new Request("https://proxy.test/auth/login", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "9.1.1.1" }, body: JSON.stringify({ email: "x@y.zz", password: "wrong-password" }) }), E);
    let last; for (let i = 0; i < 9; i++) last = await login();
    assert.strictEqual(last.status, 429);
  });

  await t("بلا قاعدة بيانات: الحسابات معطّلة والخدمة تعمل بلا تسجيل دخول", async () => {
    behavior = { groq: { models: ["openai/gpt-oss-120b"], chat: () => sse("ok") } };
    assert.strictEqual((await (await handle(req(null, null, "GET", "/health"), ENV)).json()).auth, false);
    assert.strictEqual((await handle(req({ messages: msgs }), ENV)).status, 200);
    assert.strictEqual((await handle(req({}, null, "POST", "/auth/login"), ENV)).status, 404);
  });

  await t("Google: بدء الدخول، الحالة الموقّعة، الاستبدال بـ PKCE لمرة واحدة، وربط الحساب بنفس البريد", async () => {
    const DB = fakeDB(), CID = "cid-123.apps.googleusercontent.com";
    const E = { ...ENV, DB, GOOGLE_CLIENT_ID: CID, GOOGLE_CLIENT_SECRET: "gsecret-XYZ" };
    const nodeCrypto = require("crypto");
    const verifier = nodeCrypto.randomBytes(32).toString("base64url"), challenge = nodeCrypto.createHash("sha256").update(verifier).digest("base64url");
    const get = (path) => handle(new Request("https://proxy.test" + path, { headers: { "cf-connecting-ip": "5.1.1." + (++n0) } }), E);
    const post = (path, body, token) => handle(new Request("https://proxy.test" + path, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "5.2.2." + (++n0), ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body) }), E);
    assert.strictEqual((await (await handle(req(null, null, "GET", "/health"), E)).json()).google, true);
    assert.strictEqual((await (await handle(req(null, null, "GET", "/health"), { ...ENV, DB })).json()).google, false);

    // بدء الدخول
    let r = await get("/auth/google/start?challenge=bad"); assert.ok((await r.text()).includes("nmaai://auth?error=bad"));
    r = await get("/auth/google/start?challenge=" + challenge); assert.strictEqual(r.status, 302);
    const loc = new URL(r.headers.get("location"));
    assert.strictEqual(loc.origin + loc.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.strictEqual(loc.searchParams.get("client_id"), CID);
    assert.strictEqual(loc.searchParams.get("redirect_uri"), "https://proxy.test/auth/google/callback");
    assert.ok(!r.headers.get("location").includes("gsecret"));
    const state = loc.searchParams.get("state");

    // الرد من Google
    const claims = { iss: "https://accounts.google.com", aud: CID, email: "Sara@Gmail.com", email_verified: true, name: "سارة" };
    googleReply = () => new Response(JSON.stringify({ id_token: idToken(claims) }), { status: 200 });
    r = await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state));
    let html = await r.text(); const m = html.match(/nmaai:\/\/auth\?code=([A-Za-z0-9_-]+)/); assert.ok(m, html.slice(0, 300));
    assert.ok(calls.find(c => c.prov === "google").form.includes("gsecret-XYZ"));      // السر يذهب إلى Google فقط
    assert.ok(!html.includes("gsecret"));
    const code = m[1];
    assert.strictEqual(DB.users.size, 1); assert.strictEqual([...DB.users.values()][0].email, "sara@gmail.com");

    // الاستبدال: verifier خاطئ يُرفض ويُستهلك الرمز، والصحيح يعمل لمرة واحدة فقط
    assert.strictEqual((await post("/auth/google/exchange", { code, verifier: nodeCrypto.randomBytes(32).toString("base64url") })).status, 401);
    assert.strictEqual((await post("/auth/google/exchange", { code, verifier })).status, 401);     // استُهلك
    r = await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state));
    const code2 = (await r.text()).match(/code=([A-Za-z0-9_-]+)/)[1];
    r = await post("/auth/google/exchange", { code: code2, verifier });
    assert.strictEqual(r.status, 200); const ex = await r.json();
    assert.strictEqual(ex.user.google, true); assert.strictEqual(ex.user.name, "سارة"); assert.strictEqual(DB.users.size, 1);
    assert.strictEqual((await post("/auth/google/exchange", { code: code2, verifier })).status, 401);
    // الجلسة تعمل، ومعلومة google تظهر في /auth/me
    const me = await (await handle(new Request("https://proxy.test/auth/me", { headers: { authorization: "Bearer " + ex.token, "cf-connecting-ip": "5.3.3.3" } }), E)).json();
    assert.strictEqual(me.user.google, true);

    // حالة مزوّرة/منتهية، رفض Google، مطالبات غير صالحة
    assert.ok((await (await get("/auth/google/callback?code=abc&state=s1.x.y")).text()).includes("error=state"));
    assert.ok((await (await get("/auth/google/callback?error=access_denied")).text()).includes("error=denied"));
    googleReply = () => new Response(JSON.stringify({ id_token: idToken({ ...claims, email_verified: false }) }), { status: 200 });
    assert.ok((await (await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state))).text()).includes("error=claims"));
    googleReply = () => new Response(JSON.stringify({ id_token: idToken({ ...claims, aud: "other" }) }), { status: 200 });
    assert.ok((await (await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state))).text()).includes("error=claims"));
    googleReply = () => new Response("{}", { status: 400 });
    assert.ok((await (await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state))).text()).includes("error=token"));

    // حساب Google لا يدخل بكلمة مرور، وتعديل الاسم، والحذف بالتأكيد
    let lr = await post("/auth/login", { email: "sara@gmail.com", password: "whatever12" });
    assert.strictEqual(lr.status, 401); assert.ok((await lr.json()).error.message.includes("Google"));
    r = await post("/auth/profile", { name: "  سارة   محمد " }, ex.token); assert.strictEqual((await r.json()).user.name, "سارة محمد");
    assert.strictEqual((await post("/auth/profile", { name: "" }, ex.token)).status, 400);
    assert.strictEqual((await post("/auth/profile", { name: "x" }, null)).status, 401);
    assert.strictEqual((await post("/auth/delete", { password: "x" }, ex.token)).status, 403);
    assert.strictEqual((await post("/auth/delete", { confirm: true }, ex.token)).status, 200);
    assert.strictEqual(DB.users.size, 0);

    // مستخدم كلمة مرور موجود بنفس البريد: يدخل Google إلى نفس الحساب (لا حساب مكرر)
    googleReply = () => new Response(JSON.stringify({ id_token: idToken({ ...claims, email: "pw@x.com" }) }), { status: 200 });
    assert.strictEqual((await post("/auth/signup", { name: "علي", email: "pw@x.com", password: "12345678" })).status, 201);
    r = await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state));
    const code3 = (await r.text()).match(/code=([A-Za-z0-9_-]+)/)[1];
    const ex3 = await (await post("/auth/google/exchange", { code: code3, verifier })).json();
    assert.strictEqual(DB.users.size, 1); assert.strictEqual(ex3.user.name, "علي"); assert.strictEqual(ex3.user.google, false);
    // Google غير مُعدّ: صفحة اعتذار بلا انهيار
    r = await handle(new Request("https://proxy.test/auth/google/start?challenge=" + challenge, { headers: { "cf-connecting-ip": "5.4.4.4" } }), { ...ENV, DB });
    assert.ok((await r.text()).includes("error=disabled"));
  });

  await t("حد الاستخدام: أكثر من 20 طلبًا في الدقيقة من نفس العنوان -> 429، وعنوان آخر غير متأثر", async () => {
    behavior = { groq: { models: ["openai/gpt-oss-120b"], chat: () => sse("ok") } };
    const env1 = { GROQ_API_KEY: "k" };
    let last;
    for (let i = 0; i < 21; i++) last = await handle(req({ messages: msgs }, "7.7.7.7"), env1);
    assert.strictEqual(last.status, 429);
    assert.strictEqual((await handle(req({ messages: msgs }, "8.8.8.8"), env1)).status, 200);
  });

  await t("المفاتيح لا تظهر في أي رد (نجاح أو خطأ أو health)", async () => {
    behavior = { groq: { models: ["openai/gpt-oss-120b"], chat: () => sse("hello") } };
    const outs = [await handle(req({ messages: msgs }), ENV), await handle(req(null, null, "GET", "/health"), ENV), await handle(req({}), ENV)];
    for (const r of outs) { const txt = await r.text(); for (const k of Object.values(ENV)) assert.ok(!txt.includes(k)); for (const [, v] of r.headers) for (const k of Object.values(ENV)) assert.ok(!v.includes(k)); }
  });

  console.log(`\n${pass} اختبارات ناجحة` + (process.exitCode ? " — مع إخفاقات" : ""));
  globalThis.fetch = realFetch;
})();
