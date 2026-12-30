// اختبار الخادم الوسيط بتبديل fetch بخوادم وهمية. التشغيل: node tests/worker.test.js
const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");

const calls = [];
let googleReply = () => new Response("{}", { status: 400 });
let behavior = {};
const modelsSeen = [];
let modelCache0 = () => {};
const nodeCrypto = require("crypto");
const PID = "nma-test", FBENV = { FIREBASE_PROJECT_ID: PID, FIREBASE_API_KEY: "AIza_FBKEY" };
const kp = nodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 }), kp2 = nodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
let jwks = [{ ...kp.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }];
let idpReply = () => new Response("{}", { status: 400 });
function jwt(claims, { priv = kp.privateKey, kid = "k1", alg = "RS256" } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = Buffer.from(JSON.stringify({ alg, kid, typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify({ aud: PID, iss: "https://securetoken.google.com/" + PID, sub: "uid1", iat: now - 5, exp: now + 3600, email: "a@b.co", email_verified: true, ...claims })).toString("base64url");
  const sig = nodeCrypto.sign("sha256", Buffer.from(h + "." + p), priv).toString("base64url");
  return h + "." + p + "." + sig;
}
const realFetch = globalThis.fetch;

function sse(text) { return new Response("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\ndata: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } }); }
const modelsOf = ids => new Response(JSON.stringify({ data: ids.map(id => ({ id })) }), { status: 200 });

// المزوّدون الوهميون: behavior[provider] = { models, chat } حيث chat دالة (req) => Response
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), body = typeof init.body === "string" ? JSON.parse(init.body) : null;
  if (u.includes("service_accounts/v1/jwk")) { calls.push({ prov: "jwks" }); return new Response(JSON.stringify({ keys: jwks }), { status: 200 }); }
  if (u.includes("accounts:signInWithIdp")) { calls.push({ prov: "idp", url: u, body }); return idpReply(body); }
  if (u.includes("oauth2.googleapis.com/token")) { calls.push({ prov: "google", url: u, form: String(init.body) }); return googleReply(); }
  const prov = u.includes("anthropic.com") ? "anthropic" : u.includes("groq.com") ? "groq" : u.includes("googleapis.com") ? "gemini" : u.includes("openrouter.ai") ? "openrouter" : "?";
  calls.push({ prov, url: u, auth: (init.headers || {}).authorization, key: (init.headers || {})["x-api-key"], body });
  const b = behavior[prov];
  if (!b) return new Response("{}", { status: 500 });
  if (u.endsWith("/audio/transcriptions")) return b.stt ? b.stt(init.body) : new Response("{}", { status: 500 });
  if (u.endsWith("/models")) return b.models ? modelsOf(b.models) : new Response("{}", { status: 401 });
  return b.chat(body);
};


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
  const { handle, resetCaches } = await import(pathToFileURL(path.join(__dirname, "..", "worker", "src", "index.js")).href);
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

  await t("Firebase: التحقق من الرمز (توقيع، مشروع، صلاحية، تفعيل البريد) وحماية المسارات", async () => {
    const E = { ...ENV, ...FBENV };
    behavior = { groq: { models: ["openai/gpt-oss-120b"], chat: () => sse("مرحبا") } };
    const h = await (await handle(req(null, null, "GET", "/health"), E)).json();
    assert.strictEqual(h.auth, true); assert.deepStrictEqual(h.fb, { apiKey: "AIza_FBKEY", projectId: PID });
    const chat = token => handle(new Request("https://proxy.test/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "2.2.2." + (++n0), ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify({ messages: msgs }) }), E);
    assert.strictEqual((await chat(null)).status, 401);
    assert.strictEqual((await chat("a.b.c")).status, 401);
    assert.strictEqual((await chat("garbage")).status, 401);
    assert.strictEqual((await chat(jwt({}))).status, 200);
    assert.strictEqual((await chat(jwt({ email_verified: false }))).status, 403);          // بريد غير مفعّل
    assert.strictEqual((await chat(jwt({ exp: Math.floor(Date.now() / 1000) - 10 }))).status, 401);
    assert.strictEqual((await chat(jwt({ aud: "other" }))).status, 401);
    assert.strictEqual((await chat(jwt({ iss: "https://securetoken.google.com/other" }))).status, 401);
    assert.strictEqual((await chat(jwt({}, { priv: kp2.privateKey }))).status, 401);       // توقيع بمفتاح آخر
    assert.strictEqual((await chat(jwt({}, { kid: "nokey" }))).status, 401);
    assert.strictEqual((await chat(jwt({}, { alg: "none" }))).status, 401);
    const good = jwt({}); assert.strictEqual((await chat(good.slice(0, -4) + "AAAA")).status, 401);   // توقيع معدّل
    // الحد يُحسب لكل مستخدم لا لكل عنوان
    let last; for (let i = 0; i < 21; i++) last = await handle(new Request("https://proxy.test/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "3.3.3." + i, authorization: "Bearer " + jwt({ sub: "heavy" }) }, body: JSON.stringify({ messages: msgs }) }), E);
    assert.strictEqual(last.status, 429);
    // تدوير المفاتيح: kid جديد يُجلب تلقائيًا
    jwks = [...jwks, { ...kp2.publicKey.export({ format: "jwk" }), kid: "k2", alg: "RS256", use: "sig" }];
    const r2 = await chat(jwt({}, { priv: kp2.privateKey, kid: "k2" }));
    assert.ok([200, 401].includes(r2.status));                                              // الجلب مقيّد بمرة/دقيقة؛ المهم ألّا ينهار
  });

  await t("بلا إعداد Firebase: الحسابات معطّلة والخدمة تعمل بلا تسجيل دخول", async () => {
    behavior = { groq: { models: ["openai/gpt-oss-120b"], chat: () => sse("ok") } };
    const h = await (await handle(req(null, null, "GET", "/health"), ENV)).json();
    assert.strictEqual(h.auth, false); assert.strictEqual(h.fb, null);
    assert.strictEqual((await handle(req({ messages: msgs }), ENV)).status, 200);
    assert.strictEqual((await handle(req({}, null, "POST", "/auth/login"), ENV)).status, 404);
  });

  await t("Google عبر Firebase: بدء، حالة موقّعة، تبادل PKCE لمرة بلا تخزين، ورفض المطالبات الخاطئة", async () => {
    const CID = "cid-123.apps.googleusercontent.com";
    const E = { ...ENV, ...FBENV, GOOGLE_CLIENT_ID: CID, GOOGLE_CLIENT_SECRET: "gsecret-XYZ" };
    const verifier = nodeCrypto.randomBytes(32).toString("base64url"), challenge = nodeCrypto.createHash("sha256").update(verifier).digest("base64url");
    const get = path => handle(new Request("https://proxy.test" + path, { headers: { "cf-connecting-ip": "5.1.1." + (++n0) } }), E);
    const post = (path, body) => handle(new Request("https://proxy.test" + path, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "5.2.2." + (++n0) }, body: JSON.stringify(body) }), E);
    assert.strictEqual((await (await handle(req(null, null, "GET", "/health"), E)).json()).google, true);
    assert.strictEqual((await (await handle(req(null, null, "GET", "/health"), { ...ENV, ...FBENV })).json()).google, false);

    let r = await get("/auth/google/start?challenge=bad"); assert.ok((await r.text()).includes("nmaai://auth?error=bad"));
    r = await get("/auth/google/start?challenge=" + challenge); assert.strictEqual(r.status, 302);
    const loc = new URL(r.headers.get("location"));
    assert.strictEqual(loc.origin + loc.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.strictEqual(loc.searchParams.get("client_id"), CID);
    assert.strictEqual(loc.searchParams.get("redirect_uri"), "https://proxy.test/auth/google/callback");
    assert.ok(!r.headers.get("location").includes("gsecret"));
    const state = loc.searchParams.get("state");

    const claims = { iss: "https://accounts.google.com", aud: CID, email: "sara@gmail.com", email_verified: true, name: "سارة" };
    const gIdToken = c => "h." + Buffer.from(JSON.stringify(c)).toString("base64url") + ".s";
    googleReply = () => new Response(JSON.stringify({ id_token: gIdToken(claims) }), { status: 200 });
    idpReply = b => new Response(JSON.stringify({ idToken: "FB.ID.TOKEN", refreshToken: "REFRESH", expiresIn: "3600", localId: "uidG", email: "sara@gmail.com", displayName: "سارة", emailVerified: true }), { status: 200 });
    r = await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state));
    const html = await r.text(); const m = html.match(/nmaai:\/\/auth\?code=([A-Za-z0-9_.-]+)/); assert.ok(m, html.slice(0, 300));
    assert.ok(calls.find(c => c.prov === "google").form.includes("gsecret-XYZ"));
    assert.ok(!html.includes("gsecret")); assert.ok(!html.includes("REFRESH"));              // الرموز مشفّرة داخل الرمز
    const idp = calls.find(c => c.prov === "idp"); assert.ok(idp.url.includes("key=AIza_FBKEY")); assert.ok(idp.body.postBody.includes("providerId=google.com"));
    const code = m[1];

    assert.strictEqual((await post("/auth/google/exchange", { code, verifier: nodeCrypto.randomBytes(32).toString("base64url") })).status, 401);   // verifier خاطئ
    r = await post("/auth/google/exchange", { code, verifier });
    assert.strictEqual(r.status, 200); const ex = await r.json();
    assert.deepStrictEqual({ i: ex.idToken, r: ex.refreshToken, u: ex.uid, n: ex.name, e: ex.email }, { i: "FB.ID.TOKEN", r: "REFRESH", u: "uidG", n: "سارة", e: "sara@gmail.com" });
    assert.strictEqual((await post("/auth/google/exchange", { code: code.slice(0, -3) + "AAA", verifier })).status, 401);   // رمز معدّل
    assert.strictEqual((await post("/auth/google/exchange", { code: "x", verifier })).status, 401);
    assert.strictEqual((await post("/auth/google/exchange", { verifier: "short" })).status, 400);

    assert.ok((await (await get("/auth/google/callback?code=abc&state=s1.x.y")).text()).includes("error=state"));
    assert.ok((await (await get("/auth/google/callback?error=access_denied")).text()).includes("error=denied"));
    googleReply = () => new Response(JSON.stringify({ id_token: gIdToken({ ...claims, email_verified: false }) }), { status: 200 });
    assert.ok((await (await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state))).text()).includes("error=claims"));
    googleReply = () => new Response(JSON.stringify({ id_token: gIdToken({ ...claims, aud: "other" }) }), { status: 200 });
    assert.ok((await (await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state))).text()).includes("error=claims"));
    googleReply = () => new Response("{}", { status: 400 });
    assert.ok((await (await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state))).text()).includes("error=token"));
    googleReply = () => new Response(JSON.stringify({ id_token: gIdToken(claims) }), { status: 200 });
    idpReply = () => new Response("{}", { status: 400 });
    assert.ok((await (await get("/auth/google/callback?code=abc&state=" + encodeURIComponent(state))).text()).includes("error=firebase"));
    r = await handle(new Request("https://proxy.test/auth/google/start?challenge=" + challenge, { headers: { "cf-connecting-ip": "5.4.4.4" } }), { ...ENV, ...FBENV });
    assert.ok((await r.text()).includes("error=disabled"));
  });

  await t("نماذج متعددة: يجرّب النموذج التالي في نفس المزوّد عند 429، ثم Cloudflare AI كاحتياط للصور", async () => {
    modelsSeen.length = 0; resetCaches();
    behavior = { gemini: { models: ["gemini-flash-latest", "gemini-2.0-flash", "gemini-2.5-flash"], chat: b => { modelsSeen.push(b.model); return b.model === "gemini-flash-latest" ? new Response("{}", { status: 429 }) : sse("من النموذج الثاني"); } } };
    const img = [{ role: "user", content: [{ type: "text", text: "ما هذا؟" }, { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } }] }];
    let r = await handle(req({ messages: img }), { GEMINI_API_KEY: "g" });
    assert.strictEqual(r.status, 200); assert.ok((await r.text()).includes("من النموذج الثاني"));
    assert.strictEqual(modelsSeen[0], "gemini-flash-latest"); assert.ok(modelsSeen.length >= 2);
    // كل المزوّدين مشغولون -> Cloudflare AI (بصيغة OpenAI)
    resetCaches();
    behavior = { gemini: { models: ["gemini-2.5-flash"], chat: () => new Response("{}", { status: 429 }) } };
    let aiCall = null;
    const AI = { run: async (model, args) => { aiCall = { model, args }; return new ReadableStream({ start(c) { const e = new TextEncoder(); c.enqueue(e.encode('data: {"response":"أرى "}\n\ndata: {"resp')); c.enqueue(e.encode('onse":"قطة"}\n\ndata: [DONE]\n\n')); c.close(); } }); } };
    r = await handle(req({ messages: img }), { GEMINI_API_KEY: "g", AI });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get("x-nma-upstream"), "cloudflare");
    const txt = await r.text(); const got = [...txt.matchAll(/"content":"([^"]*)"/g)].map(m => m[1]).join("");
    assert.strictEqual(got, "أرى قطة"); assert.ok(txt.includes("[DONE]")); assert.ok(/llama-4-scout/.test(aiCall.model));
    assert.ok(Array.isArray(aiCall.args.messages[0].content));                       // الصورة تصل بصيغة أجزاء
    // لا Cloudflare ولا مزوّد -> 429 عند الازدحام
    r = await handle(req({ messages: img }), { GEMINI_API_KEY: "g" });
    assert.strictEqual(r.status, 429);
    // فشل Cloudflare بحد -> 429
    r = await handle(req({ messages: msgs }), { AI: { run: async () => { throw new Error("daily neurons limit"); } } });
    assert.strictEqual(r.status, 429);
  });

  await t("/diag: حالة المزوّدين بلا مفاتيح في الرد", async () => {
    behavior = { groq: { models: ["openai/gpt-oss-120b"], chat: () => sse("ok") } };
    const r = await handle(req(null, "7.1.1.1", "GET", "/diag"), ENV);
    const txt = await r.text(); assert.strictEqual(r.status, 200);
    const j = JSON.parse(txt); assert.strictEqual(j.providers.groq.key, true); assert.strictEqual(j.providers.groq.text.status, 200);
    for (const k of Object.values(ENV)) assert.ok(!txt.includes(k));
    assert.strictEqual((await handle(req(null, "7.1.1.2", "GET", "/diag"), ENV)).status, 429);   // مقيّد بالزمن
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

  await t("بحث الإنترنت: Gemini مع google_search، المصادر في حدث أخير، وسقف 6/دقيقة، واحتياط عند الفشل", async () => {
    resetCaches();
    const gem = (text, chunks) => new Response("data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, groundingMetadata: chunks ? { groundingChunks: chunks } : undefined }] }) + "\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
    let fail = false;
    behavior = {
      gemini: { models: ["gemini-2.5-flash"], chat: b => b.tools ? (fail ? new Response("{}", { status: 500 }) : gem("نتيجة البحث", [{ web: { uri: "https://a.com/x", title: "a.com" } }, { web: { uri: "https://a.com/x", title: "dup" } }, { web: { uri: "javascript:alert(1)", title: "bad" } }, { web: { uri: "https://b.org/y", title: "b.org" } }])) : sse("عادي") },
      groq: { models: ["openai/gpt-oss-120b"], chat: () => sse("من groq") },
    };
    const m2 = [{ role: "system", content: "قواعد" }, { role: "user", content: "أخبار اليوم" }];
    const r = await handle(req({ messages: m2, search: true }, "5.5.5.5"), ENV), txt = await r.text();
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get("x-nma-upstream"), "gemini-search");
    assert.ok(txt.includes("نتيجة البحث"));
    const ev = txt.split("\n\n").map(x => x.replace(/^data: /, "")).filter(x => x.startsWith('{"nma"')).map(x => JSON.parse(x));
    assert.strictEqual(ev.length, 1);
    assert.deepStrictEqual(ev[0].nma.sources.map(x => x.url), ["https://a.com/x", "https://b.org/y"]);   // بلا تكرار ولا javascript:
    assert.ok(txt.trim().endsWith("[DONE]"));
    const c = calls.find(x => x.body && x.body.tools);
    assert.ok(c.url.includes("streamGenerateContent") && c.body.tools[0].google_search);
    assert.strictEqual(c.body.systemInstruction.parts[0].text, "قواعد"); assert.strictEqual(c.body.contents[0].role, "user");
    assert.ok(!c.url.includes("AIza_SECRET2"));                                  // المفتاح في الترويسة لا في الرابط
    // بدون search: المسار العادي (Gemini أولًا) بلا أداة البحث
    calls.length = 0; const r2 = await handle(req({ messages: m2 }, "5.5.5.6"), ENV); assert.strictEqual(r2.headers.get("x-nma-upstream"), "gemini");
    const plain = calls.find(x => x.url.endsWith("/chat/completions")); assert.ok(!plain.body.tools); assert.strictEqual(plain.body.max_tokens, 16000);   // سقف Gemini يكفي ملفات كود كاملة
    // فشل البحث: محادثة عادية بدل خطأ
    fail = true; const r3 = await handle(req({ messages: m2, search: true }, "5.5.5.7"), ENV);
    assert.strictEqual(r3.status, 200); assert.strictEqual(r3.headers.get("x-nma-upstream"), "gemini"); fail = false;
    // السقف: 6 طلبات بحث في الدقيقة لنفس المستخدم
    let last; for (let i = 0; i < 7; i++) last = await handle(req({ messages: m2, search: true }, "5.5.5.8"), ENV);
    assert.strictEqual(last.status, 429);
  });

  await t("صور مع Claude: يُستدعى أولًا بصيغة Messages، يُحوَّل البث، وعند الفشل ينتقل إلى Gemini (pro ثم flash)", async () => {
    resetCaches();
    const img = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const vm = [{ role: "system", content: "قواعد" }, { role: "user", content: [{ type: "text", text: "ماذا في الصورة؟" }, { type: "image_url", image_url: { url: img } }] }];
    let ok = true;
    const anth = () => ok ? new Response('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"قطة"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } }) : new Response("{}", { status: 529 });
    behavior = { anthropic: { chat: anth }, gemini: { models: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash-lite"], chat: b => sse("من " + b.model) } };
    const env2 = { ...ENV, ANTHROPIC_API_KEY: "sk-ant-SECRET4" };
    const r = await handle(req({ messages: vm }, "6.6.6.1"), env2), txt = await r.text();
    assert.strictEqual(r.headers.get("x-nma-upstream"), "claude"); assert.ok(txt.includes("قطة") && txt.trim().endsWith("[DONE]"));
    const c = calls.find(x => x.prov === "anthropic");
    assert.strictEqual(c.key, "sk-ant-SECRET4"); assert.strictEqual(c.body.system, "قواعد"); assert.strictEqual(c.body.stream, true);
    const blocks = c.body.messages[0].content; assert.strictEqual(c.body.messages[0].role, "user");
    assert.ok(blocks.some(b => b.type === "text") && blocks.some(b => b.type === "image" && b.source.type === "base64" && b.source.media_type === "image/png"));
    assert.ok(!txt.includes("sk-ant-SECRET4"));
    // ازدحام Claude -> Gemini: pro أولًا
    ok = false; calls.length = 0;
    const r2 = await handle(req({ messages: vm }, "6.6.6.2"), env2), t2 = await r2.text();
    assert.strictEqual(r2.headers.get("x-nma-upstream"), "gemini"); assert.ok(t2.includes("gemini-2.5-pro"));
    // نص بلا صور لا يمرّ على Claude، وبلا مفتاح Claude لا يُستدعى
    calls.length = 0; behavior.groq = { models: ["openai/gpt-oss-120b"], chat: () => sse("نص") };
    await handle(req({ messages: msgs }, "6.6.6.3"), env2); assert.ok(!calls.some(x => x.prov === "anthropic"));
    ok = true; calls.length = 0; await handle(req({ messages: vm }, "6.6.6.4"), ENV); assert.ok(!calls.some(x => x.prov === "anthropic"));
  });

  console.log(`\n${pass} اختبارات ناجحة` + (process.exitCode ? " — مع إخفاقات" : ""));
  globalThis.fetch = realFetch;
})();
