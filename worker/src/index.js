/* NMA-Ai proxy: Cloudflare Worker يحتفظ بمفاتيح المزوّدين سرًّا ويمرّر طلبات المحادثة.
   واجهة متوافقة مع OpenAI:  GET /v1/models  و  POST /v1/chat/completions
   يجرّب المزوّدين بالترتيب (Groq ثم Gemini ثم OpenRouter) وينتقل للتالي عند الازدحام أو الخطأ. */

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
  },
  gemini: {
    base: "https://generativelanguage.googleapis.com/v1beta/openai", keyVar: "GEMINI_API_KEY",
    accept: id => /^gemini/i.test(id), prefer: [/flash(?!.*lite)/i, /flash/i], sortDesc: true,
  },
  openrouter: {
    base: "https://openrouter.ai/api/v1", keyVar: "OPENROUTER_API_KEY",
    accept: id => /:free$/.test(id), prefer: [/nemotron.*ultra|inkling|minimax|gemma.*31b/i],
  },
};

const LIMITS = { perMinute: 20, maxMessages: 60, maxChars: 24000, maxTokens: 2000, defaultTokens: 1500 };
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
  const names = (env.PROVIDER_ORDER || "groq,gemini,openrouter").split(",").map(s => s.trim()).filter(n => UPSTREAMS[n]);
  return names.filter(n => env[UPSTREAMS[n].keyVar]);
}

async function resolveModel(name, env) {
  const hit = modelCache.get(name);
  if (hit && Date.now() - hit.at < 3600000) return hit.id;
  const up = UPSTREAMS[name];
  const res = await fetch(up.base + "/models", { headers: { authorization: "Bearer " + env[up.keyVar] } });
  if (!res.ok) throw Object.assign(new Error("models " + res.status), { status: res.status });
  const j = await res.json();
  let ids = (j.data || j.models || []).map(m => String(m.id || m.name || "").replace(/^models\//, "")).filter(Boolean)
    .filter(id => !HIDE.test(id) && up.accept(id));
  if (up.sortDesc) ids.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  let id = null;
  for (const re of up.prefer) { id = ids.find(x => re.test(x)); if (id) break; }
  id = id || ids[0];
  if (!id) throw Object.assign(new Error("no model"), { status: 404 });
  modelCache.set(name, { id, at: Date.now() });
  return id;
}

function validate(body) {
  if (!body || !Array.isArray(body.messages) || !body.messages.length) return "أرسل مصفوفة messages.";
  if (body.messages.length > LIMITS.maxMessages) return "عدد الرسائل كبير جدًا.";
  let chars = 0;
  for (const m of body.messages) {
    if (!m || !["user", "assistant", "system"].includes(m.role) || typeof m.content !== "string") return "صيغة الرسائل غير صحيحة.";
    chars += m.content.length;
  }
  if (chars > LIMITS.maxChars) return "المحادثة أطول من الحد المسموح. ابدأ محادثة جديدة.";
  return null;
}

export async function handle(req, env) {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  if (url.pathname === "/" || url.pathname === "/health") {
    return new Response(JSON.stringify({ ok: true, service: "nma-ai-proxy", providers: order(env).length }), {
      headers: { "content-type": "application/json", ...CORS },
    });
  }
  if (url.pathname === "/v1/models" && req.method === "GET") {
    return new Response(JSON.stringify({ data: [{ id: "nma-auto", object: "model" }] }), { headers: { "content-type": "application/json", ...CORS } });
  }
  if (url.pathname !== "/v1/chat/completions" || req.method !== "POST") return json(404, "المسار غير موجود.");

  const ip = req.headers.get("cf-connecting-ip") || "unknown";
  if (limited(ip)) return json(429, "طلبات كثيرة خلال دقيقة. انتظر قليلًا.", { "retry-after": "30" });

  let body;
  try { body = await req.json(); } catch (e) { return json(400, "الجسم ليس JSON صالحًا."); }
  const bad = validate(body);
  if (bad) return json(bad.includes("أطول") || bad.includes("كبير") ? 413 : 400, bad);

  const providers = order(env);
  if (!providers.length) return json(503, "الخدمة غير مهيأة بعد (لا توجد مفاتيح).");

  const temperature = Math.min(1.5, Math.max(0, typeof body.temperature === "number" ? body.temperature : 0.7));
  const maxTokens = Math.min(LIMITS.maxTokens, Math.max(1, Number(body.max_tokens) || LIMITS.defaultTokens));
  const messages = body.messages.map(m => ({ role: m.role, content: m.content }));   // نمرّر الحقول المسموحة فقط

  let sawRate = false;
  for (const name of providers) {
    const up = UPSTREAMS[name];
    try {
      const model = await resolveModel(name, env);
      const res = await fetch(up.base + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + env[up.keyVar] },
        body: JSON.stringify({ model, messages, stream: true, temperature, max_tokens: maxTokens }),
      });
      if (res.ok) {
        return new Response(res.body, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-nma-upstream": name, ...CORS },
        });
      }
      if (res.status === 429) sawRate = true;
      if (res.status === 404 || res.status === 400) modelCache.delete(name);   // ربما اختفى النموذج: أعد الاختيار لاحقًا
      try { await res.body.cancel(); } catch (e) { /* تجاهل */ }
    } catch (e) {
      if (e && e.status === 429) sawRate = true;
    }
  }
  return sawRate
    ? json(429, "الخدمة المجانية مشغولة الآن. حاول بعد دقيقة.", { "retry-after": "60" })
    : json(503, "تعذّر الوصول إلى خدمات الذكاء الاصطناعي مؤقتًا.");
}

export default { fetch: (req, env) => handle(req, env) };
