/* طبقة الاتصال بمزوّدي النماذج: Gemini + أي خادم متوافق مع OpenAI (Groq, OpenRouter, Ollama...).
   تعمل في المتصفح/أندرويد وفي Node (للاختبار). لا تعتمد على أي مكتبة خارجية. */
(function (root) {
  "use strict";

  var PROVIDERS = {
    nma: {
      id: "nma", name: "NMA-Ai (مدمج، بدون مفتاح)", kind: "openai", builtin: true,
      base: "", keyUrl: "",
      note: "الخدمة الافتراضية: تعمل مباشرة دون أي مفتاح أو إعداد."
    },
    gemini: {
      id: "gemini", name: "Google Gemini", kind: "gemini",
      base: "https://generativelanguage.googleapis.com/v1beta",
      keyUrl: "https://aistudio.google.com/apikey",
      note: "مجاني بدون بطاقة بنكية. أسرع بداية."
    },
    groq: {
      id: "groq", name: "Groq", kind: "openai",
      base: "https://api.groq.com/openai/v1",
      keyUrl: "https://console.groq.com/keys",
      note: "مجاني، وسريع جدًا."
    },
    openrouter: {
      id: "openrouter", name: "OpenRouter", kind: "openai",
      base: "https://openrouter.ai/api/v1",
      keyUrl: "https://openrouter.ai/keys",
      note: "نماذج مجانية متعددة (الوسم :free)."
    },
    custom: {
      id: "custom", name: "خادم مخصص (Ollama / LM Studio / OpenAI)", kind: "openai",
      base: "", keyUrl: "",
      note: "أي عنوان متوافق مع OpenAI، مثل http://192.168.1.5:11434/v1"
    }
  };

  function ApiError(kind, message, status) {
    this.name = "ApiError"; this.kind = kind; this.message = message; this.status = status || 0;
  }
  ApiError.prototype = Object.create(Error.prototype);

  function baseOf(cfg) {
    var p = PROVIDERS[cfg.provider];
    if (!p) throw new ApiError("bad", "مزوّد غير معروف.");
    var b = (cfg.provider === "custom" ? (cfg.baseUrl || "") : cfg.provider === "nma" ? (cfg.baseUrl ? cfg.baseUrl.replace(/\/+$/, "") + "/v1" : "") : p.base).trim().replace(/\/+$/, "");
    if (!b) throw new ApiError("bad", cfg.provider === "nma" ? "الخدمة المدمجة غير مفعّلة في هذه النسخة. اختر مزوّدًا ومفتاحًا من الإعدادات." : "أدخل عنوان الخادم في الإعدادات.");
    return b;
  }

  function needKey(cfg) {
    if (cfg.provider === "custom" || cfg.provider === "nma") return; // لا يحتاجان مفتاحًا من المستخدم
    if (!cfg.apiKey || !cfg.apiKey.trim()) throw new ApiError("auth", "أضف مفتاح API من الإعدادات أولًا.");
  }

  function headers(cfg, json) {
    var h = {};
    if (json) h["Content-Type"] = "application/json";
    var key = (cfg.apiKey || "").trim();
    if (PROVIDERS[cfg.provider].kind === "gemini") h["x-goog-api-key"] = key;
    else if (key) h["Authorization"] = "Bearer " + key;
    return h;
  }

  async function failFromResponse(res, cfg) {
    var msg = "";
    try {
      var j = await res.json();
      msg = (j && j.error && (j.error.message || (typeof j.error === "string" ? j.error : ""))) || "";
    } catch (e) { /* ليس JSON */ }
    var s = res.status;
    if (cfg && cfg.provider === "nma" && s === 403 && /فعّل بريدك/.test(msg)) return new ApiError("verify", msg, s);
    if (cfg && cfg.provider === "nma" && s === 401) return new ApiError("session", "انتهت جلستك. سجّل الدخول من جديد.", s);
    if (cfg && cfg.provider === "nma" && s === 429) return new ApiError("rate", msg || "الخدمة مشغولة الآن. حاول بعد دقيقة.", s);
    if (cfg && cfg.provider === "nma" && s !== 429 && s < 500 && msg) return new ApiError(s === 413 ? "bad" : "bad", msg, s);
    if (s === 401 || s === 403 || (s === 400 && /api key|api_key|invalid key/i.test(msg)))
      return new ApiError("auth", "المفتاح غير صالح أو لا يملك الصلاحية. تحقق منه في الإعدادات.", s);
    if (s === 402) return new ApiError("quota", "رصيد الحساب غير كافٍ لهذا النموذج. جرّب نموذجًا مجانيًا.", s);
    if (s === 404) return new ApiError("model", "النموذج غير موجود أو غير متاح لحسابك. اختر نموذجًا آخر من الإعدادات.", s);
    if (s === 429) return new ApiError("rate", "الخدمة مشغولة الآن. حاول بعد دقيقة.", s);
    if (s >= 500) return new ApiError("server", "خطأ مؤقت في خادم المزوّد. حاول بعد قليل.", s);
    return new ApiError("bad", msg ? "رفض المزوّد الطلب: " + msg : "فشل الطلب (" + s + ").", s);
  }

  function wrapNetwork(e) {
    if (e && (e.name === "AbortError" || e.kind)) return e;
    return new ApiError("network", "تعذّر الاتصال بالخادم. تحقق من الإنترنت أو من عنوان الخادم.");
  }

  /* ---------- قوائم النماذج ---------- */
  var HIDE = /embed|tts|whisper|orpheus|guard|safeguard|image|imagen|veo|lyria|live|transcri|audio|moderation|aqa/i;

  async function listModels(cfg, signal) {
    if (cfg.provider === "nma") return [{ id: "nma-auto", label: "تلقائي" }];
    needKey(cfg);
    var base = baseOf(cfg), p = PROVIDERS[cfg.provider], out = [];
    try {
      if (p.kind === "gemini") {
        var res = await fetch(base + "/models?pageSize=200", { headers: headers(cfg), signal: signal });
        if (!res.ok) throw await failFromResponse(res);
        var j = await res.json();
        (j.models || []).forEach(function (m) {
          var id = String(m.name || "").replace(/^models\//, "");
          var ok = (m.supportedGenerationMethods || []).indexOf("generateContent") >= 0;
          if (ok && /^(gemini|gemma)/i.test(id) && !HIDE.test(id)) out.push({ id: id, label: m.displayName || id });
        });
        out.sort(function (a, b) { return b.id.localeCompare(a.id, "en", { numeric: true }); });
      } else {
        var r2 = await fetch(base + "/models", { headers: headers(cfg), signal: signal });
        if (!r2.ok) throw await failFromResponse(r2);
        var j2 = await r2.json();
        (j2.data || j2.models || []).forEach(function (m) {
          var id = m.id || m.name; if (!id) return;
          if (cfg.provider === "openrouter" && !/:free$/.test(id)) return;
          if (HIDE.test(id)) return;
          out.push({ id: id, label: id });
        });
        out.sort(function (a, b) { return a.id.localeCompare(b.id, "en", { numeric: true }); });
      }
    } catch (e) { throw wrapNetwork(e); }
    if (!out.length) throw new ApiError("model", "لم أجد نماذج صالحة للمحادثة في هذا الحساب.");
    return out;
  }

  // اختيار افتراضي معقول من القائمة
  function pickDefault(provider, models) {
    var ids = models.map(function (m) { return m.id; });
    var pref = {
      gemini: [/flash(?!.*lite)/i, /flash/i],
      groq: [/gpt-oss-120b/i, /llama.*70b/i, /gpt-oss/i],
      openrouter: [/nemotron.*ultra|inkling|minimax|gemma.*31b/i],
      custom: []
    }[provider] || [];
    for (var i = 0; i < pref.length; i++) for (var k = 0; k < ids.length; k++) if (pref[i].test(ids[k])) return ids[k];
    return ids[0];
  }

  /* ---------- قراءة SSE ---------- */
  async function readSSE(res, onData, signal) {
    if (!res.body || !res.body.getReader) {           // احتياط: متصفح بلا بث
      var t = await res.text(); t.split(/\r?\n\r?\n/).forEach(function (ev) { handleEvent(ev, onData); }); return;
    }
    var reader = res.body.getReader(), dec = new TextDecoder("utf-8"), buf = "";
    while (true) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buf += dec.decode(chunk.value, { stream: true });
      var parts = buf.split(/\r?\n\r?\n/);
      buf = parts.pop();
      for (var i = 0; i < parts.length; i++) if (handleEvent(parts[i], onData) === "stop") { try { reader.cancel(); } catch (e) {} return; }
    }
    buf += dec.decode();
    if (buf.trim()) handleEvent(buf, onData);
  }

  function handleEvent(ev, onData) {
    var data = [];
    ev.split(/\r?\n/).forEach(function (line) {
      if (line.indexOf("data:") === 0) data.push(line.slice(5).replace(/^ /, ""));
    });
    if (!data.length) return;
    var s = data.join("\n").trim();
    if (!s) return;
    if (s === "[DONE]") return "stop";
    var obj; try { obj = JSON.parse(s); } catch (e) { return; }
    onData(obj);
  }

  /* ---------- المحادثة ---------- */
  async function streamChat(cfg, req) {
    needKey(cfg);
    if (cfg.provider === "nma" && !cfg.model) cfg = Object.assign({}, cfg, { model: "nma-auto" });
    if (!cfg.model) throw new ApiError("model", "اختر نموذجًا من الإعدادات أولًا.");
    var base = baseOf(cfg), p = PROVIDERS[cfg.provider];
    var temp = typeof req.temperature === "number" ? req.temperature : 0.7;
    var url, body;
    if (p.kind === "gemini") {
      url = base + "/models/" + encodeURIComponent(cfg.model) + ":streamGenerateContent?alt=sse";
      body = {
        contents: req.messages.map(function (m) {
          var parts = (m.images || []).map(function (im) { return { inline_data: { mime_type: im.mime, data: im.data } }; });
          parts.push({ text: m.content });
          return { role: m.role === "assistant" ? "model" : "user", parts: parts };
        }),
        generationConfig: { temperature: temp }
      };
      if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
    } else {
      url = base + "/chat/completions";
      var msgs = req.system ? [{ role: "system", content: req.system }] : [];
      body = {
        model: cfg.model, stream: true, temperature: temp,
        messages: msgs.concat(req.messages.map(function (m) {
          if (!m.images || !m.images.length) return { role: m.role, content: m.content };
          var parts = [{ type: "text", text: m.content }];
          m.images.forEach(function (im) { parts.push({ type: "image_url", image_url: { url: "data:" + im.mime + ";base64," + im.data } }); });
          return { role: m.role, content: parts };
        }))
      };
    }

    if (req.search && cfg.provider === "nma") body.search = true;
    var got = false, blocked = "";
    function emit(t) { if (t) { got = true; req.onToken(t); } }

    try {
      var res = await fetch(url, { method: "POST", headers: headers(cfg, true), body: JSON.stringify(body), signal: req.signal });
      if (!res.ok) throw await failFromResponse(res, cfg);
      await readSSE(res, function (o) {
        if (o.nma) { if (o.nma.sources && req.onSources) req.onSources(o.nma.sources); return; }
        if (o.error) {
          var em = typeof o.error === "string" ? o.error : (o.error.message || "");
          throw new ApiError("server", em ? "انقطع الرد: " + em : "انقطع الرد من المزوّد.");
        }
        if (p.kind === "gemini") {
          if (o.promptFeedback && o.promptFeedback.blockReason) blocked = o.promptFeedback.blockReason;
          var c = o.candidates && o.candidates[0];
          if (c && c.content && c.content.parts) c.content.parts.forEach(function (part) { if (!part.thought) emit(part.text); });
          if (c && c.finishReason === "SAFETY" && !got) blocked = "SAFETY";
        } else {
          var ch = o.choices && o.choices[0];
          if (ch && ch.delta) emit(ch.delta.content);
        }
      }, req.signal);
    } catch (e) { throw wrapNetwork(e); }

    if (!got) {
      if (blocked) throw new ApiError("blocked", "حجب المزوّد هذا الطلب لأسباب تتعلق بالسلامة. جرّب صياغة أخرى.");
      throw new ApiError("empty", "لم يرجع النموذج أي رد. جرّب نموذجًا آخر.");
    }
  }

  /* ---------- تحويل الصوت إلى نص (الخدمة المدمجة فقط) ---------- */
  async function transcribe(cfg, blob, signal) {
    if (cfg.provider !== "nma") throw new ApiError("bad", "الإملاء الصوتي متاح مع الخدمة المدمجة فقط.");
    var base = baseOf(cfg), type = (blob.type || "audio/webm");
    var res;
    try { res = await fetch(base.replace(/\/v1$/, "") + "/v1/audio/transcriptions?lang=ar", { method: "POST", headers: Object.assign({ "Content-Type": type.split(";")[0] }, headers(cfg)), body: blob, signal: signal }); }
    catch (e) { throw wrapNetwork(e); }
    if (!res.ok) throw await failFromResponse(res, cfg);
    var j = await res.json();
    return String(j.text || "").trim();
  }

  /* ---------- توليد صورة (الخدمة المدمجة فقط) ---------- */
  async function generateImage(cfg, prompt, signal) {
    if (cfg.provider !== "nma") throw new ApiError("bad", "توليد الصور متاح مع الخدمة المدمجة فقط.");
    var res;
    try { res = await fetch(baseOf(cfg).replace(/\/v1$/, "") + "/v1/images/generations", { method: "POST", headers: headers(cfg, true), body: JSON.stringify({ prompt: prompt }), signal: signal }); }
    catch (e) { throw wrapNetwork(e); }
    if (!res.ok) throw await failFromResponse(res, cfg);
    var j = await res.json();
    if (!j.image) throw new ApiError("empty", "لم تُرجع الخدمة صورة. جرّب وصفًا آخر.");
    return "data:" + (j.mime || "image/jpeg") + ";base64," + j.image;
  }

  /* ---------- حسابات الخدمة المدمجة ---------- */
  var ACCOUNT_PATH = { googleExchange: "/auth/google/exchange" };
  async function account(cfg, action, body, token) {
    var base = (cfg.baseUrl || "").replace(/\/+$/, "");
    if (!base) throw new ApiError("bad", "الخدمة المدمجة غير مفعّلة في هذه النسخة.");
    var opt = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) };
    if (token) opt.headers["Authorization"] = "Bearer " + token;
    var res;
    try { res = await fetch(base + ACCOUNT_PATH[action], opt); } catch (e) { throw wrapNetwork(e); }
    var j = null; try { j = await res.json(); } catch (e) { /* ليس JSON */ }
    if (!res.ok) {
      var msg = (j && j.error && j.error.message) || (res.status >= 500 ? "خطأ مؤقت في الخادم. حاول بعد قليل." : "تعذّر إتمام الطلب.");
      throw new ApiError(res.status === 429 ? "rate" : res.status >= 500 ? "server" : "bad", msg, res.status);
    }
    return j || {};
  }
  // معلومات الخدمة (هل الحسابات مفعّلة؟). تعيد null إن تعذّر الوصول.
  async function serviceInfo(cfg, timeoutMs) {
    var base = (cfg.baseUrl || "").replace(/\/+$/, ""); if (!base) return null;
    var ctl = typeof AbortController !== "undefined" ? new AbortController() : null, t = ctl && setTimeout(function () { ctl.abort(); }, timeoutMs || 7000);
    try {
      var res = await fetch(base + "/health", { signal: ctl ? ctl.signal : undefined });
      if (!res.ok) return null;
      var j = await res.json(); return j && j.ok ? j : null;
    } catch (e) { return null; } finally { if (t) clearTimeout(t); }
  }

  var api = { account: account, serviceInfo: serviceInfo, generateImage: generateImage, transcribe: transcribe, PROVIDERS: PROVIDERS, ApiError: ApiError, listModels: listModels, streamChat: streamChat, pickDefault: pickDefault };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.NMAProviders = api;
})(typeof window !== "undefined" ? window : globalThis);
