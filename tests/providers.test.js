// اختبار طبقة الاتصال بخوادم وهمية تحاكي Gemini وخوادم OpenAI. التشغيل: node tests/providers.test.js
const http = require("http");
const assert = require("assert");
const P = require("../www/providers.js");

const sleep = ms => new Promise(r => setTimeout(r, ms));

// يكتب البايتات على دفعات صغيرة، ويقطع حروفًا عربية (بايتان لكل حرف) في منتصفها عمدًا
async function dribble(res, str, size = 7) {
  const b = Buffer.from(str, "utf8");
  for (let i = 0; i < b.length; i += size) { res.write(b.subarray(i, i + size)); await sleep(2); }
}

let lastBody = null;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  let body = ""; for await (const c of req) body += c;
  const j = body ? JSON.parse(body) : null;
  const auth = req.headers["authorization"] || "", gkey = req.headers["x-goog-api-key"] || "";

  // ---- Gemini ----
  if (url.pathname === "/g/models") {
    if (gkey !== "GOOD") { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "API key not valid. Please pass a valid API key." } })); }
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ models: [
      { name: "models/gemini-3.5-flash", displayName: "Gemini 3.5 Flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.5-flash-lite", displayName: "Lite", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-2.5-pro", displayName: "Pro", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-embedding-2", displayName: "Emb", supportedGenerationMethods: ["embedContent"] },
      { name: "models/gemini-live-x", displayName: "Live", supportedGenerationMethods: ["generateContent"] },
      { name: "models/veo-3", displayName: "Veo", supportedGenerationMethods: ["generateContent"] },
    ] }));
  }
  if (url.pathname.startsWith("/g/models/") && url.pathname.endsWith(":streamGenerateContent")) {
    if (gkey !== "GOOD") { res.writeHead(403, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "denied" } })); }
    if (url.pathname.includes("limited")) { res.writeHead(429, { "content-type": "application/json" }); return res.end("{}"); }
    if (url.pathname.includes("blocked")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      return res.end('data: {"promptFeedback":{"blockReason":"SAFETY"}}\r\n\r\n');
    }
    if (url.pathname.includes("vis")) {
      lastBody = j; res.writeHead(200, { "content-type": "text/event-stream" });
      return res.end("data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }) + "\r\n\r\n");
    }
    assert.strictEqual(j.contents[0].role, "user");
    assert.strictEqual(j.contents[1].role, "model");               // assistant -> model
    assert.strictEqual(j.systemInstruction.parts[0].text, "SYS");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const ev = t => "data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] }) + "\r\n\r\n";
    const thought = "data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text: "IGNORED", thought: true }] } }] }) + "\r\n\r\n";
    await dribble(res, thought + ev("مرحبا ") + ev("بك، ") + ev("كيف أساعدك؟"));
    return res.end();
  }

  // ---- OpenAI-compatible ----
  if (url.pathname === "/o/models") {
    if (auth !== "Bearer GOOD" && !url.searchParams.has("nokey")) { res.writeHead(401, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "Invalid API Key" } })); }
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ data: [{ id: "openai/gpt-oss-120b" }, { id: "whisper-large-v3" }, { id: "meta/llama-3.3-70b" }, { id: "playai-tts" }] }));
  }
  if (url.pathname === "/or/models") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ data: [{ id: "a/paid-model" }, { id: "google/gemma-4-31b-it:free" }, { id: "nvidia/nemotron-3-ultra:free" }] }));
  }
  if (url.pathname === "/o/chat/completions") {
    if (auth !== "Bearer GOOD") { res.writeHead(401, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "Invalid API Key" } })); }
    if (j.model === "limited") { res.writeHead(429, { "content-type": "application/json" }); return res.end("{}"); }
    if (j.model === "boom") { res.writeHead(500); return res.end("oops"); }
    assert.strictEqual(j.stream, true);
    if (j.model === "vis") {
      lastBody = j; res.writeHead(200, { "content-type": "text/event-stream" });
      return res.end("data: " + JSON.stringify({ choices: [{ delta: { content: "ok" } }] }) + "\n\ndata: [DONE]\n\n");
    }
    if (j.model === "m") assert.strictEqual(j.messages[0].role, "system");   // الطلب العادي يحمل تعليمات النظام
    res.writeHead(200, { "content-type": "text/event-stream" });
    const d = t => "data: " + JSON.stringify({ choices: [{ delta: t === null ? { role: "assistant" } : { content: t } }] }) + "\n\n";
    if (j.model === "midfail") {
      await dribble(res, d("جزء ") + 'data: {"error":{"message":"upstream died"}}\n\n');
      return res.end();
    }
    if (j.model === "slow") {                       // للتجربة: إلغاء أثناء البث
      res.write(d("أول"));
      await sleep(400); res.write(d(" ثاني")); await sleep(400); return res.end(d(" ثالث"));
    }
    await dribble(res, ": OPENROUTER PROCESSING\n\n" + d(null) + d("Hello ") + d("عالم ") + d("😀 ✓") + "data: [DONE]\n\n");
    return res.end();
  }
  res.writeHead(404); res.end("{}");
});

let pass = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log("  ✔", name); }
  catch (e) { console.log("  ✘", name, "\n    ", e && e.stack || e); process.exitCode = 1; }
}
async function rejects(fn, kind) {
  try { await fn(); } catch (e) { assert.strictEqual(e.kind, kind, `kind=${e.kind} msg=${e.message}`); return e; }
  assert.fail("expected rejection " + kind);
}

server.listen(0, async () => {
  const B = "http://127.0.0.1:" + server.address().port;
  const gem = (o = {}) => Object.assign({ provider: "gemini", apiKey: "GOOD", model: "gemini-3.5-flash" }, o);
  const oai = (o = {}) => Object.assign({ provider: "custom", baseUrl: B + "/o", apiKey: "GOOD", model: "m" }, o);
  // Gemini يستخدم عنوانًا ثابتًا؛ نعيد توجيهه إلى الخادم الوهمي لهذا الاختبار فقط
  P.PROVIDERS.gemini.base = B + "/g";
  P.PROVIDERS.groq.base = B + "/o";
  P.PROVIDERS.openrouter.base = B + "/or";
  console.log("اختبارات طبقة الاتصال:");

  await t("Gemini: قائمة النماذج تُفلتر (يبقى المحادثة فقط) وتُرتَّب", async () => {
    const m = await P.listModels(gem());
    assert.deepStrictEqual(m.map(x => x.id), ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-2.5-pro"]);
    assert.strictEqual(P.pickDefault("gemini", m), "gemini-3.5-flash");   // يفضّل flash غير lite
  });
  await t("Gemini: مفتاح خاطئ -> خطأ auth برسالة عربية", async () => {
    const e = await rejects(() => P.listModels(gem({ apiKey: "BAD" })), "auth");
    assert.ok(/المفتاح/.test(e.message));
  });
  await t("Gemini: بث الرد مع تقطيع الحروف العربية وتجاهل أجزاء التفكير", async () => {
    let out = "";
    await P.streamChat(gem(), { system: "SYS", messages: [{ role: "user", content: "هلا" }, { role: "assistant", content: "هلا" }, { role: "user", content: "ثم؟" }], onToken: s => out += s });
    assert.strictEqual(out, "مرحبا بك، كيف أساعدك؟");
  });
  await t("الصور: Gemini يرسلها inline_data قبل النص، وOpenAI يرسلها image_url ضمن مصفوفة", async () => {
    const msgs = [{ role: "user", content: "ما هذا؟", images: [{ mime: "image/jpeg", data: "QUJD" }] }, { role: "assistant", content: "صورة" }, { role: "user", content: "وبعد؟" }];
    await P.streamChat(gem({ model: "vis" }), { messages: msgs, onToken() {} });
    const parts = lastBody.contents[0].parts;
    assert.deepStrictEqual(parts[0], { inline_data: { mime_type: "image/jpeg", data: "QUJD" } });
    assert.strictEqual(parts[1].text, "ما هذا؟");
    assert.deepStrictEqual(lastBody.contents[2].parts, [{ text: "وبعد؟" }]);     // بلا صور: نص فقط
    await P.streamChat(oai({ model: "vis" }), { messages: msgs, onToken() {} });
    const c0 = lastBody.messages[0].content;
    assert.ok(Array.isArray(c0)); assert.strictEqual(c0[0].type, "text");
    assert.strictEqual(c0[1].image_url.url, "data:image/jpeg;base64,QUJD");
    assert.strictEqual(lastBody.messages[2].content, "وبعد؟");
  });
  await t("Gemini: 429 -> rate", () => rejects(() => P.streamChat(gem({ model: "limited" }), { messages: [{ role: "user", content: "x" }], onToken() {} }), "rate"));
  await t("Gemini: حجب السلامة -> blocked", () => rejects(() => P.streamChat(gem({ model: "blocked" }), { messages: [{ role: "user", content: "x" }], onToken() {} }), "blocked"));

  await t("OpenAI-compatible: قائمة النماذج تستبعد الصوت والـ tts", async () => {
    const m = await P.listModels(oai());
    assert.deepStrictEqual(m.map(x => x.id).sort(), ["meta/llama-3.3-70b", "openai/gpt-oss-120b"]);
    assert.strictEqual(P.pickDefault("groq", m), "openai/gpt-oss-120b");
  });
  await t("OpenRouter: تظهر النماذج :free فقط", async () => {
    const m = await P.listModels({ provider: "openrouter", apiKey: "k" });
    assert.deepStrictEqual(m.map(x => x.id).sort(), ["google/gemma-4-31b-it:free", "nvidia/nemotron-3-ultra:free"]);
  });
  await t("OpenAI-compatible: بث الرد + تجاهل التعليقات و [DONE] والإيموجي سليم", async () => {
    let out = "";
    await P.streamChat(oai(), { system: "SYS", messages: [{ role: "user", content: "hi" }], onToken: s => out += s });
    assert.strictEqual(out, "Hello عالم 😀 ✓");
  });
  await t("OpenAI-compatible: 401 -> auth | 429 -> rate | 500 -> server", async () => {
    await rejects(() => P.streamChat(oai({ apiKey: "BAD" }), { messages: [{ role: "user", content: "x" }], onToken() {} }), "auth");
    await rejects(() => P.streamChat(oai({ model: "limited" }), { messages: [{ role: "user", content: "x" }], onToken() {} }), "rate");
    await rejects(() => P.streamChat(oai({ model: "boom" }), { messages: [{ role: "user", content: "x" }], onToken() {} }), "server");
  });
  await t("خطأ أثناء البث بعد وصول جزء من الرد -> يُرمى server", async () => {
    let out = "";
    await rejects(() => P.streamChat(oai({ model: "midfail" }), { messages: [{ role: "user", content: "x" }], onToken: s => out += s }), "server");
    assert.strictEqual(out, "جزء ");   // ما وصل قبل الخطأ يبقى متاحًا للواجهة
  });
  await t("إيقاف التوليد (AbortController) أثناء البث", async () => {
    const ac = new AbortController(); let out = "";
    setTimeout(() => ac.abort(), 150);
    const e = await rejects(() => P.streamChat(oai({ model: "slow" }), { messages: [{ role: "user", content: "x" }], signal: ac.signal, onToken: s => out += s }), undefined).catch(x => x);
    assert.ok(out.startsWith("أول") && !out.includes("ثالث"), "got: " + out);
  });
  await t("لا مفتاح -> auth محليًا دون اتصال | خادم مخصص بلا مفتاح مسموح", async () => {
    await rejects(() => P.streamChat({ provider: "groq", apiKey: "", model: "m" }, { messages: [], onToken() {} }), "auth");
    const m = await P.listModels({ provider: "custom", baseUrl: B + "/o?nokey=1", apiKey: "" }).catch(e => e);
    assert.ok(Array.isArray(m) || m.kind !== "auth");
  });
  await t("خادم غير قابل للوصول -> network", () => rejects(() => P.streamChat({ provider: "custom", baseUrl: "http://127.0.0.1:1", apiKey: "", model: "m" }, { messages: [{ role: "user", content: "x" }], onToken() {} }), "network"));

  console.log(`\n${pass} اختبارات ناجحة` + (process.exitCode ? " — مع إخفاقات" : ""));
  server.close();
});
