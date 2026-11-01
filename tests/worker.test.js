// اختبار الخادم الوسيط بتبديل fetch بخوادم وهمية. التشغيل: node tests/worker.test.js
const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");

const calls = [];
let behavior = {};
const realFetch = globalThis.fetch;

function sse(text) { return new Response("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\ndata: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } }); }
const modelsOf = ids => new Response(JSON.stringify({ data: ids.map(id => ({ id })) }), { status: 200 });

// المزوّدون الوهميون: behavior[provider] = { models, chat } حيث chat دالة (req) => Response
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), body = typeof init.body === "string" ? JSON.parse(init.body) : null;
  const prov = u.includes("groq.com") ? "groq" : u.includes("googleapis.com") ? "gemini" : u.includes("openrouter.ai") ? "openrouter" : "?";
  calls.push({ prov, url: u, auth: (init.headers || {}).authorization, body });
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
