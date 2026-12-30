import { authUser, handleAuth, authConfigured, googleConfigured } from "./auth.js";
import { handleBrain, BRAIN_LIMITS } from "./brain.js";

/* NMA-Ai proxy: Cloudflare Worker يحتفظ بمفاتيح المزوّدين سرًّا ويمرّر طلبات المحادثة.
   واجهة متوافقة مع OpenAI:  GET /v1/models  و  POST /v1/chat/completions
   يجرّب المزوّدين بالترتيب (Gemini ثم Groq ثم OpenRouter) وينتقل للتالي عند الازدحام أو الخطأ. */

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
  "access-control-expose-headers": "x-nma-upstream",
  "access-control-max-age": "86400",
};

const HIDE = /embed|tts|whisper|orpheus|guard|safeguard|image|imagen|veo|lyria|live|transcri|audio|moderation|aqa/i;

// أسماء النماذج تتغير كثيرًا، لذلك نجلب القائمة الحالية من المزوّد ونختار منها (مع تخزين مؤقت ساعة)
const UPSTREAMS = {
  groq: {
    base: "https://api.groq.com/openai/v1", keyVar: "GROQ_API_KEY",
    accept: () => true, prefer: [/gpt-oss-120b/i, /llama.*70b/i, /gpt-oss/i],
    vision: { accept: id => /llama-4|scout|maverick|vision/i.test(id), prefer: [/scout/i, /maverick/i, /vision/i] },
  },
  gemini: {
    base: "https://generativelanguage.googleapis.com/v1beta/openai", keyVar: "GEMINI_API_KEY",
    accept: id => /^gemini/i.test(id), prefer: [/flash(?!.*lite)/i, /flash/i], sortDesc: true,
    vision: { accept: id => /^gemini/i.test(id), prefer: [/pro/i, /flash(?!.*lite)/i, /flash/i] },
  },
  openrouter: {
    base: "https://openrouter.ai/api/v1", keyVar: "OPENROUTER_API_KEY",
    accept: id => /:free$/.test(id), prefer: [/nemotron.*ultra|inkling|minimax|gemma.*31b/i],
    vision: { accept: id => /:free$/.test(id) && /gemma|vl|vision|llama-4/i.test(id), prefer: [/gemma/i, /vl/i, /llama-4/i] },
  },
};

const LIMITS = { searchPerMinute: 6, perMinute: 20,maxMessages: 60, maxChars: 64000, maxTokens: 2000,
  maxAudioBytes: 2500000, maxPrompt: 600, imagesPerMinute: 4, maxImages: 3, maxImageChars: 1500000, maxTotalImageChars: 4000000 };
// سقف الرد لكل مزوّد: Gemini يتحمّل ملفات كود كاملة، وGroq المجاني يحسب السقف من حصة الدقيقة
const MAX_OUT = { gemini: 16000, groq: 2000, openrouter: 4000 };
const outCap = (name, asked) => { const top = MAX_OUT[name] || LIMITS.maxTokens; return Math.min(top, Math.max(1, Number(asked) || top)); };
const brainHits = new Map();
const IMG_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+\/=]+$/;
const imgHits = new Map();
const hits = new Map();          // ip -> [timestamps]  (على مستوى النسخة الواحدة من الـ Worker)
const modelCache = new Map();    // provider -> { id, at }

function json(status, message, extra) {
  return new Response(JSON.stringify({ error: { message } }), {
    status, headers: { "content-type": "application/json; charset=utf-8", ...CORS, ...(extra || {}) },
  });
}

function limited(ip) {
  const now = Date.now(), arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 60000) hits.delete(k);
  return arr.length > LIMITS.perMinute;
}

function order(env) {
  const names = (env.PROVIDER_ORDER || "gemini,groq,openrouter").split(",").map(s => s.trim()).filter(n => UPSTREAMS[n]);
  return names.filter(n => env[UPSTREAMS[n].keyVar]);
}

// قائمة مرشّحين مرتّبة (حتى 4) بدل نموذج واحد: لكل نموذج حصة مجانية مستقلة، فإن ازدحم أحدها جرّبنا التالي
async function resolveModels(name, env, vision) {
  const key = vision ? name + ":v" : name;
  const hit = modelCache.get(key);
  if (hit && Date.now() - hit.at < 3600000) return hit.ids;
  const up0 = UPSTREAMS[name];
  const up = vision ? { ...up0, ...up0.vision } : up0;
  if (vision && !up0.vision) throw Object.assign(new Error("no vision"), { status: 404 });
  const res = await fetch(up.base + "/models", { headers: { authorization: "Bearer " + env[up.keyVar] } });
  if (!res.ok) throw Object.assign(new Error("models " + res.status), { status: res.status });
  const j = await res.json();
  let ids = (j.data || j.models || []).map(m => String(m.id || m.name || "").replace(/^models\//, "")).filter(Boolean)
    .filter(id => !HIDE.test(id) && up.accept(id));
  if (up.sortDesc) ids.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  const out = [];
  for (const re of up.prefer) { let k = 0; for (const id of ids) if (re.test(id) && !out.includes(id) && k++ < 2) out.push(id); }
  for (const id of ids) if (!out.includes(id)) out.push(id);
  if (!out.length) throw Object.assign(new Error("no model"), { status: 404 });
  const top = out.slice(0, 4);
  modelCache.set(key, { ids: top, at: Date.now() });
  return top;
}

/* Cloudflare Workers AI كمزوّد احتياطي (بلا مفتاح خارجي): يضمن عمل الصور والمحادثة حتى لو ازدحمت الخدمات الأخرى. */
const CF_MODELS = { vision: ["@cf/meta/llama-4-scout-17b-16e-instruct", "@cf/meta/llama-3.2-11b-vision-instruct"], text: ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-3.1-8b-instruct"] };
function cfToOpenAI(stream) {
  const dec = new TextDecoder(), enc = new TextEncoder();
  let buf = "";
  const emit = (ctl, tok) => ctl.enqueue(enc.encode("data: " + JSON.stringify({ choices: [{ delta: { content: tok } }] }) + "\n\n"));
  const line = (ctl, l) => {
    l = l.trim(); if (!l.startsWith("data:")) return;
    const d = l.slice(5).trim(); if (!d || d === "[DONE]") return;
    try { const j = JSON.parse(d); const t = typeof j.response === "string" ? j.response : (j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content) || ""; if (t) emit(ctl, t); } catch (e) { /* سطر ناقص */ }
  };
  return stream.pipeThrough(new TransformStream({
    transform(chunk, ctl) { buf += dec.decode(chunk, { stream: true }); const parts = buf.split("\n"); buf = parts.pop(); parts.forEach(l => line(ctl, l)); },
    flush(ctl) { if (buf) line(ctl, buf); ctl.enqueue(enc.encode("data: [DONE]\n\n")); },
  }));
}
async function cfChat(env, vision, messages, temperature, maxTokens) {
  if (!env.AI) return { error: 0 };
  let rate = false;
  for (const model of vision ? CF_MODELS.vision : CF_MODELS.text) {
    try {
      const out = await env.AI.run(model, { messages, stream: true, temperature, max_tokens: maxTokens });
      if (out && typeof out.getReader === "function") return { stream: cfToOpenAI(out), model };
    } catch (e) { if (/limit|capacity|quota|429|neurons/i.test(String(e && e.message || e))) rate = true; }
  }
  return { error: rate ? 429 : 503 };
}

/* Claude (Anthropic) لتحليل الصور: واجهة Messages الأصلية، يُحوَّل بثها إلى صيغة OpenAI.
   اختياري: يعمل فقط إن وُجد ANTHROPIC_API_KEY، وعند أي فشل أو ازدحام ننتقل للمزوّدين الآخرين. */
function toAnthropic(messages) {
  const system = [], out = [];
  for (const m of messages) {
    const blocks = [];
    if (typeof m.content === "string") { if (m.content) blocks.push({ type: "text", text: m.content }); }
    else for (const p of m.content) {
      if (p.type === "text") { if (p.text) blocks.push({ type: "text", text: p.text }); }
      else { const mm = /^data:([^;]+);base64,(.+)$/.exec(p.image_url.url); if (mm) blocks.push({ type: "image", source: { type: "base64", media_type: mm[1], data: mm[2] } }); }
    }
    if (m.role === "system") { for (const b of blocks) system.push(b.text); continue; }
    if (!blocks.length) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) prev.content.push(...blocks); else out.push({ role: m.role, content: blocks });
  }
  while (out.length && out[0].role !== "user") out.shift();
  return { system: system.join("\n\n") || undefined, messages: out };
}
function anthropicToOpenAI(stream) {
  const dec = new TextDecoder(), enc = new TextEncoder();
  let buf = "";
  const line = (ctl, l) => {
    l = l.trim(); if (!l.startsWith("data:")) return;
    let j; try { j = JSON.parse(l.slice(5).trim()); } catch (e) { return; }
    if (j.type === "content_block_delta" && j.delta && j.delta.type === "text_delta" && j.delta.text) ctl.enqueue(enc.encode("data: " + JSON.stringify({ choices: [{ delta: { content: j.delta.text } }] }) + "\n\n"));
  };
  return stream.pipeThrough(new TransformStream({
    transform(chunk, ctl) { buf += dec.decode(chunk, { stream: true }); const parts = buf.split("\n"); buf = parts.pop(); parts.forEach(l => line(ctl, l)); },
    flush(ctl) { if (buf) line(ctl, buf); ctl.enqueue(enc.encode("data: [DONE]\n\n")); },
  }));
}
async function claudeChat(env, messages, maxTokens) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const { system, messages: msgs } = toAnthropic(messages);
  if (!msgs.length) return null;
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: env.ANTHROPIC_MODEL || "claude-sonnet-5-5", max_tokens: maxTokens, stream: true, system, messages: msgs }),
    });
    if (res.ok && res.body) return new Response(anthropicToOpenAI(res.body), { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-nma-upstream": "claude", ...CORS } });
    try { await res.body.cancel(); } catch (e) { /* تجاهل */ }
  } catch (e) { /* شبكة */ }
  return null;
}

/* بحث الإنترنت: Gemini مع أداة google_search (لا مفتاح إضافي). يُحوَّل البث إلى صيغة OpenAI،
   وتُرسل المصادر في حدث أخير {"nma":{"sources":[{title,url}]}} قبل [DONE]. */
const searchHits = new Map();
function searchLimited(ip) {
  const now = Date.now(), arr = (searchHits.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now); searchHits.set(ip, arr);
  if (searchHits.size > 5000) for (const [k, v] of searchHits) if (!v.length || now - v[v.length - 1] > 60000) searchHits.delete(k);
  return arr.length > LIMITS.searchPerMinute;
}
function toGemini(messages) {
  const sys = [], contents = [];
  for (const m of messages) {
    const parts = [];
    if (typeof m.content === "string") parts.push({ text: m.content });
    else for (const p of m.content) {
      if (p.type === "text") parts.push({ text: p.text });
      else { const mm = /^data:([^;]+);base64,(.+)$/.exec(p.image_url.url); if (mm) parts.push({ inline_data: { mime_type: mm[1], data: mm[2] } }); }
    }
    if (m.role === "system") sys.push(...parts.filter(p => p.text));
    else contents.push({ role: m.role === "assistant" ? "model" : "user", parts });
  }
  return { contents, systemInstruction: sys.length ? { parts: sys } : undefined };
}
function geminiToOpenAI(stream) {
  const dec = new TextDecoder(), enc = new TextEncoder();
  let buf = "", sent = false;
  const found = new Map();
  const send = (ctl, o) => ctl.enqueue(enc.encode("data: " + JSON.stringify(o) + "\n\n"));
  const line = (ctl, l) => {
    l = l.trim(); if (!l.startsWith("data:")) return;
    let j; try { j = JSON.parse(l.slice(5).trim()); } catch (e) { return; }
    const c = j.candidates && j.candidates[0]; if (!c) return;
    if (c.content && c.content.parts) for (const p of c.content.parts) if (typeof p.text === "string" && !p.thought && p.text) { sent = true; send(ctl, { choices: [{ delta: { content: p.text } }] }); }
    const chunks = c.groundingMetadata && c.groundingMetadata.groundingChunks;
    if (chunks) for (const g of chunks) {
      const w = g && g.web; if (!w || !w.uri || !/^https?:\/\//.test(w.uri)) continue;
      if (!found.has(w.uri)) found.set(w.uri, { title: String(w.title || w.uri).slice(0, 80), url: w.uri });
    }
  };
  return { sent: () => sent, stream: stream.pipeThrough(new TransformStream({
    transform(chunk, ctl) { buf += dec.decode(chunk, { stream: true }); const parts = buf.split("\n"); buf = parts.pop(); parts.forEach(l => line(ctl, l)); },
    flush(ctl) {
      if (buf) line(ctl, buf);
      if (found.size) send(ctl, { nma: { sources: [...found.values()].slice(0, 6) } });
      ctl.enqueue(enc.encode("data: [DONE]\n\n"));
    },
  })) };
}
async function searchChat(env, messages, temperature, maxTokens) {
  if (!env.GEMINI_API_KEY) return null;
  let models; try { models = await resolveModels("gemini", env, false); } catch (e) { return null; }
  const { contents, systemInstruction } = toGemini(messages);
  for (const model of models.slice(0, 2)) {
    try {
      const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":streamGenerateContent?alt=sse", {
        method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify({ contents, systemInstruction, tools: [{ google_search: {} }], generationConfig: { temperature, maxOutputTokens: maxTokens } }),
      });
      if (res.ok && res.body) return new Response(geminiToOpenAI(res.body).stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-nma-upstream": "gemini-search", ...CORS } });
      try { await res.body.cancel(); } catch (e) { /* تجاهل */ }
    } catch (e) { /* جرّب التالي */ }
  }
  return null;   // تعذّر البحث: نكمل بمحادثة عادية
}

// يتحقق من الرسائل ويُعيد نسخة منقّاة. المحتوى نص أو مصفوفة أجزاء (نص/صورة data:) لرسائل المستخدم فقط.
function sanitize(body) {
  const bad = (status, error) => ({ status, error });
  if (!body || !Array.isArray(body.messages) || !body.messages.length) return bad(400, "أرسل مصفوفة messages.");
  if (body.messages.length > LIMITS.maxMessages) return bad(413, "عدد الرسائل كبير جدًا.");
  let chars = 0, images = 0, imgChars = 0;
  const messages = [];
  for (const m of body.messages) {
    if (!m || !["user", "assistant", "system"].includes(m.role)) return bad(400, "صيغة الرسائل غير صحيحة.");
    if (typeof m.content === "string") { chars += m.content.length; messages.push({ role: m.role, content: m.content }); continue; }
    if (m.role !== "user" || !Array.isArray(m.content) || !m.content.length) return bad(400, "صيغة الرسائل غير صحيحة.");
    const parts = [];
    for (const p of m.content) {
      if (p && p.type === "text" && typeof p.text === "string") { chars += p.text.length; parts.push({ type: "text", text: p.text }); }
      else if (p && p.type === "image_url" && p.image_url && typeof p.image_url.url === "string") {
        const u = p.image_url.url;
        if (!IMG_URL.test(u)) return bad(400, "صيغة الصورة غير مدعومة.");
        if (u.length > LIMITS.maxImageChars) return bad(413, "الصورة كبيرة جدًا.");
        images++; imgChars += u.length; parts.push({ type: "image_url", image_url: { url: u } });
      } else return bad(400, "صيغة الرسائل غير صحيحة.");
    }
    messages.push({ role: m.role, content: parts });
  }
  if (chars > LIMITS.maxChars) return bad(413, "المحادثة أطول من الحد المسموح. ابدأ محادثة جديدة.");
  if (images > LIMITS.maxImages) return bad(413, "عدد الصور كبير جدًا (الحد " + LIMITS.maxImages + ").");
  if (imgChars > LIMITS.maxTotalImageChars) return bad(413, "حجم الصور كبير جدًا.");
  return { messages, vision: images > 0 };
}

// تحويل الكلام إلى نص عبر Whisper على Groq. الجسم: بايتات الصوت الخام (webm/ogg/mp4/wav) بنوع audio/*
const AUDIO_EXT = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/aac": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav" };
async function transcribe(req, env, ip) {
  if (limited(ip)) return json(429, "طلبات كثيرة خلال دقيقة. انتظر قليلًا.", { "retry-after": "30" });
  if (!env.GROQ_API_KEY) return json(503, "خدمة تحويل الصوت غير مهيأة.");
  const type = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!AUDIO_EXT[type]) return json(400, "صيغة الصوت غير مدعومة.");
  const buf = await req.arrayBuffer();
  if (buf.byteLength < 800) return json(400, "التسجيل قصير جدًا.");
  if (buf.byteLength > LIMITS.maxAudioBytes) return json(413, "التسجيل طويل جدًا.");
  const lang = (new URL(req.url).searchParams.get("lang") || "").toLowerCase();
  let status = 503;
  for (const model of ["whisper-large-v3-turbo", "whisper-large-v3"]) {
    try {
      const fd = new FormData();
      fd.append("file", new Blob([buf], { type }), "voice." + AUDIO_EXT[type]);
      fd.append("model", model); fd.append("response_format", "json"); fd.append("temperature", "0");
      if (/^[a-z]{2}$/.test(lang)) fd.append("language", lang);
      const res = await fetch(UPSTREAMS.groq.base + "/audio/transcriptions", { method: "POST", headers: { authorization: "Bearer " + env.GROQ_API_KEY }, body: fd });
      if (res.ok) {
        const j = await res.json();
        return new Response(JSON.stringify({ text: String(j.text || "").trim() }), { headers: { "content-type": "application/json; charset=utf-8", ...CORS } });
      }
      status = res.status; try { await res.body.cancel(); } catch (e) { /* تجاهل */ }
    } catch (e) { /* جرّب التالي */ }
  }
  return status === 429 ? json(429, "الخدمة مشغولة الآن. حاول بعد دقيقة.", { "retry-after": "60" }) : json(503, "تعذّر تحويل الصوت إلى نص مؤقتًا.");
}

// توليد صور بـ Cloudflare Workers AI (FLUX schnell). الجسم: {prompt}. الرد: {image: base64, mime}
async function generateImage(req, env, ip) {
  const now = Date.now();
  const arr = (imgHits.get(ip) || []).filter(t => now - t < 60000); arr.push(now); imgHits.set(ip, arr);
  if (imgHits.size > 5000) for (const [k, v] of imgHits) if (now - v[v.length - 1] > 60000) imgHits.delete(k);
  if (arr.length > LIMITS.imagesPerMinute) return json(429, "طلبات رسم كثيرة. انتظر قليلًا.", { "retry-after": "30" });
  if (!env.AI) return json(503, "خدمة توليد الصور غير مفعّلة.");
  let body; try { body = await req.json(); } catch (e) { return json(400, "الجسم ليس JSON صالحًا."); }
  const prompt = body && typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) return json(400, "أرسل وصف الصورة prompt.");
  if (prompt.length > LIMITS.maxPrompt) return json(413, "الوصف طويل جدًا.");
  try {
    const out = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", { prompt, steps: 4 });
    if (!out || typeof out.image !== "string" || !out.image) return json(503, "لم تُرجع الخدمة صورة. جرّب وصفًا آخر.");
    return new Response(JSON.stringify({ image: out.image, mime: "image/jpeg" }), { headers: { "content-type": "application/json", ...CORS } });
  } catch (e) {
    const m = String(e && e.message || e);
    if (/nsfw|flagged|safety/i.test(m)) return json(400, "رفضت الخدمة هذا الوصف. جرّب صياغة أخرى.");
    if (/limit|quota|capacity|neurons|429/i.test(m)) return json(429, "انتهى الحد المجاني لتوليد الصور اليوم. حاول لاحقًا.");
    return json(503, "تعذّر توليد الصورة مؤقتًا.");
  }
}

/* فحص تشخيصي بلا أسرار: حالة كل مزوّد ونماذجه، مع طلب صغير حقيقي (نص وصورة). مقيّد بمرة كل 20 ثانية. */
let lastDiag = 0;
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
async function diag(env) {
  if (Date.now() - lastDiag < 20000) return json(429, "انتظر 20 ثانية بين كل فحص.");
  lastDiag = Date.now();
  const clean = t => String(t || "").replace(/(AIza|sk-[a-z]*-?|gsk_)[A-Za-z0-9_-]+/g, "***").slice(0, 160);
  const out = { providers: {}, cloudflare: { ai: !!env.AI }, claude: { key: !!env.ANTHROPIC_API_KEY } };
  for (const name of Object.keys(UPSTREAMS)) {
    const up = UPSTREAMS[name];
    if (!env[up.keyVar]) { out.providers[name] = { key: false }; continue; }
    const r = { key: true };
    for (const vision of [false, true]) {
      const tag = vision ? "vision" : "text";
      try {
        const models = await resolveModels(name, env, vision); r[tag] = { models: models.slice(0, 3) };
        const content = vision ? [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: PIXEL } }] : "hi";
        const res = await fetch(up.base + "/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + env[up.keyVar] },
          body: JSON.stringify({ model: models[0], messages: [{ role: "user", content }], max_tokens: 5 }) });
        r[tag].status = res.status;
        if (!res.ok) { let t = ""; try { t = await res.text(); } catch (e) { /* لا شيء */ } r[tag].error = clean(t); }
      } catch (e) { r[tag] = { error: clean(e && e.message), status: e && e.status || 0 }; }
    }
    out.providers[name] = r;
  }
  if (env.AI) {
    for (const vision of [false, true]) {
      const tag = vision ? "vision" : "text", model = CF_MODELS[tag][0];
      try {
        const content = vision ? [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: PIXEL } }] : "hi";
        await env.AI.run(model, { messages: [{ role: "user", content }], max_tokens: 5 }); out.cloudflare[tag] = { model, ok: true };
      } catch (e) { out.cloudflare[tag] = { model, ok: false, error: clean(e && e.message) }; }
    }
  }
  return new Response(JSON.stringify(out, null, 1), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS } });
}

export async function handle(req, env) {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  if (url.pathname === "/" || url.pathname === "/health") {
    return new Response(JSON.stringify({ ok: true, service: "nma-ai-proxy", providers: order(env).length, auth: authConfigured(env), google: googleConfigured(env), fb: authConfigured(env) ? { apiKey: env.FIREBASE_API_KEY, projectId: env.FIREBASE_PROJECT_ID } : null }), {
      headers: { "content-type": "application/json", ...CORS },
    });
  }
  if (url.pathname === "/diag" && req.method === "GET") return diag(env);
  if (url.pathname === "/v1/models" && req.method === "GET") {
    return new Response(JSON.stringify({ data: [{ id: "nma-auto", object: "model" }] }), { headers: { "content-type": "application/json", ...CORS } });
  }
  if (url.pathname.startsWith("/auth/")) {
    return authConfigured(env) ? handleAuth(req, env, url, CORS) : json(404, "الحسابات غير مفعّلة في هذه النسخة.");
  }
  const isBrain = url.pathname === "/v1/brain" || url.pathname.startsWith("/v1/brain/");
  const isChat = url.pathname === "/v1/chat/completions" && req.method === "POST";
  const isImg = url.pathname === "/v1/images/generations" && req.method === "POST";
  const isStt = url.pathname === "/v1/audio/transcriptions" && req.method === "POST";
  if (!isChat && !isImg && !isStt && !isBrain) return json(404, "المسار غير موجود.");

  // عند تفعيل الحسابات: لا خدمة بلا تسجيل دخول، والحد يُحسب لكل مستخدم لا لكل عنوان
  let ip = req.headers.get("cf-connecting-ip") || "unknown", user = null;
  if (authConfigured(env)) {
    try { user = await authUser(req, env); } catch (e) { return json(503, "خدمة الحسابات غير متاحة مؤقتًا."); }
    if (!user) return json(401, "سجّل الدخول للمتابعة.");
    if (!user.emailVerified) return json(403, "فعّل بريدك الإلكتروني أولًا للمتابعة.");
    ip = "u:" + user.id;
  }
  if (isBrain) {                                       // بلا حسابات: user = null فيبقى الدماغ مغلقًا
    const now = Date.now(), arr = (brainHits.get(ip) || []).filter(t => now - t < 60000); arr.push(now); brainHits.set(ip, arr);
    if (brainHits.size > 5000) brainHits.clear();
    if (arr.length > BRAIN_LIMITS.perMinute) return json(429, "طلبات كثيرة خلال دقيقة. انتظر قليلًا.", { "retry-after": "30" });
    return handleBrain(req, env, url, user, CORS);
  }
  if (isImg) return generateImage(req, env, ip);
  if (isStt) return transcribe(req, env, ip);
  if (limited(ip)) return json(429, "طلبات كثيرة خلال دقيقة. انتظر قليلًا.", { "retry-after": "30" });

  let body;
  try { body = await req.json(); } catch (e) { return json(400, "الجسم ليس JSON صالحًا."); }
  const clean = sanitize(body);
  if (clean.error) return json(clean.status, clean.error);

  let providers = order(env);
  if (clean.vision) providers = ["gemini", "groq", "openrouter"].filter(n => providers.includes(n));   // الرؤية: Gemini أولًا
  if (!providers.length && !env.AI && !env.ANTHROPIC_API_KEY) return json(503, "الخدمة غير مهيأة بعد (لا توجد مفاتيح).");

  const temperature = Math.min(1.5, Math.max(0, typeof body.temperature === "number" ? body.temperature : 0.7));
  const cap = name => outCap(name, body.max_tokens);
  const messages = clean.messages;   // نمرّر الحقول المنقّاة فقط

  if (body.search === true && !clean.vision) {
    if (searchLimited(ip)) return json(429, "طلبات بحث كثيرة. انتظر قليلًا ثم حاول.", { "retry-after": "30" });
    const sr = await searchChat(env, messages, temperature, cap("gemini"));
    if (sr) return sr;
  }

  if (clean.vision && env.ANTHROPIC_API_KEY) {         // الصور: Claude أولًا إن توفّر مفتاحه
    const cr = await claudeChat(env, messages, cap("claude"));
    if (cr) return cr;
  }

  let sawRate = false;
  for (const name of providers) {
    const up = UPSTREAMS[name];
    let models;
    try { models = await resolveModels(name, env, clean.vision); }
    catch (e) { if (e && e.status === 429) sawRate = true; continue; }
    for (const model of models) {
      try {
        const res = await fetch(up.base + "/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + env[up.keyVar] },
          body: JSON.stringify({ model, messages, stream: true, temperature, max_tokens: cap(name) }),
        });
        if (res.ok) {
          return new Response(res.body, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-nma-upstream": name, ...CORS },
          });
        }
        if (res.status === 429) sawRate = true;
        try { await res.body.cancel(); } catch (e) { /* تجاهل */ }
        if (res.status === 401 || res.status === 403) break;                     // مفتاح مرفوض: لا فائدة من بقية نماذج هذا المزوّد
        if (res.status === 404 || res.status === 400) modelCache.delete(clean.vision ? name + ":v" : name);
      } catch (e) { /* شبكة: جرّب التالي */ }
    }
  }
  const cf = await cfChat(env, clean.vision, messages, temperature, cap("cloudflare"));
  if (cf.stream) return new Response(cf.stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-nma-upstream": "cloudflare", ...CORS } });
  if (cf.error === 429) sawRate = true;
  return sawRate
    ? json(429, "الخدمة المجانية مشغولة الآن. حاول بعد دقيقة.", { "retry-after": "60" })
    : json(503, "تعذّر الوصول إلى خدمات الذكاء الاصطناعي مؤقتًا.");
}

export function resetCaches() { modelCache.clear(); }

export default { fetch: (req, env) => handle(req, env) };
