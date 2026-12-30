/* دماغ نبراس في التطبيق: اتصال بفرع brain في GitHub (عبر الخادم الوسيط)، والذاكرة، والبحث في الملفات المعرفية.
   البحث (BM25) مكتوب من الصفر ويعمل على الهاتف. لا مكتبات خارجية. */
(function (root) {
  "use strict";
  var MAX_FILE = 300000, MAX_FACTS = 80, MAX_FACT = 300;

  /* ---------- الاتصال ---------- */
  function create(o) {               // o: { base(), token() }
    function err(kind, message, status) { var e = new Error(message); e.kind = kind; e.status = status || 0; return e; }
    async function call(path, opt) {
      opt = opt || {}; var res;
      try { res = await fetch(o.base() + "/v1/brain" + path, { method: opt.body ? "POST" : "GET", headers: Object.assign({ Authorization: "Bearer " + o.token() }, opt.body ? { "Content-Type": "application/json" } : {}), body: opt.body ? JSON.stringify(opt.body) : undefined }); }
      catch (e) { throw err("network", "لا يوجد اتصال بالإنترنت."); }
      if (res.ok) return opt.text ? res.text() : res.json();
      if (res.status === 404 && path === "") return { owner: false, enabled: false, files: [] };      // خادم أقدم بلا دماغ
      var m = ""; try { m = (await res.json()).error.message; } catch (e) { /* ليس JSON */ }
      throw err(res.status === 401 ? "session" : res.status === 429 ? "rate" : "server", m || "تعذّر الوصول إلى GitHub.", res.status);
    }
    var api = {
      status: function () { return call(""); },
      commit: function (put, del) { return call("/commit", { body: { put: put || [], del: del || [] } }).then(function (r) { return r.files; }); },
      // محتوى الملف لا يتغير لنفس sha، لذلك نخزّنه مؤقتًا على الهاتف
      file: async function (sha) {
        var key = "https://brain.local/" + sha, c = null;
        try { c = root.caches ? await root.caches.open("nibras-brain") : null; var h = c && await c.match(key); if (h) return await h.text(); } catch (e) { c = null; }
        var t = await call("/file?sha=" + sha, { text: true });
        try { if (c) await c.put(key, new Response(t)); } catch (e) { /* بلا تخزين مؤقت */ }
        return t;
      },
      forget: function () { try { if (root.caches) return root.caches.delete("nibras-brain"); } catch (e) { /* لا شيء */ } }
    };
    return api;
  }

  /* ---------- المحادثات: الاسم يحمل وقت آخر تعديل فلا نحتاج لتنزيل ما لم يتغير ---------- */
  function chatPath(id, updated) { return "chats/" + id + "~" + (updated || 0) + ".json"; }
  function chatsOf(files) {
    var by = {};
    files.forEach(function (f) {
      var m = /^chats\/(.+)~(\d+)\.json$/.exec(f.path); if (!m) return;
      var r = by[m[1]] || (by[m[1]] = { id: m[1], updated: -1, paths: [] });
      r.paths.push(f.path); if (+m[2] > r.updated) { r.updated = +m[2]; r.sha = f.sha; }
    });
    return Object.keys(by).map(function (k) { return by[k]; });
  }

  /* ---------- الذاكرة ---------- */
  var MEM_HEAD = "# ذاكرة نبراس\n\nسطر لكل معلومة. يمكنك التعديل هنا مباشرة.\n\n";
  function parseMemory(t) { return String(t || "").split("\n").map(function (l) { var m = /^\s*[-*]\s+(.+?)\s*$/.exec(l); return m && m[1]; }).filter(Boolean).slice(0, MAX_FACTS); }
  function formatMemory(a) { return MEM_HEAD + a.map(function (x) { return "- " + x; }).join("\n") + (a.length ? "\n" : ""); }
  function looksSecret(t) { return /(AIza[\w-]{10}|sk-[\w-]{10}|gsk_\w{10}|gh[pousr]_\w{10}|github_pat_\w{10}|-----BEGIN)/.test(t) || /(كلمة (السر|المرور)|الرقم السري|password|api[ _-]?key|مفتاح api)\s*(هي|هو|is|[:=])/i.test(t); }
  // «تذكّر أن…» أو «تذكّر: …» أو «احفظ في ذاكرتك …». يُرجع المعلومة أو null
  function factFrom(text) {
    var t = String(text || "").replace(/[\u064B-\u0652]/g, "").trim();
    var m = /^(?:تذكر|remember)(?:\s*:\s*|\s+(?:أن|ان|that)\s+|\s+(?=[أا]نني?\s|[أا]ني\s))([\s\S]+)$/i.exec(t) || /^(?:احفظ|سجل)\s+(?:في|ب)\s*(?:ذاكرتك|الذاكرة)\s*:?\s*(?:أن\s+|ان\s+)?([\s\S]+)$/.exec(t);
    var f = m && m[1].replace(/\s+/g, " ").trim(); return f ? f.slice(0, MAX_FACT) : null;
  }

  /* ---------- البحث ---------- */
  var STOP = {}; ("في من على الى عن ما هو هي هذا هذه ذلك التي الذي كيف هل لماذا متى اين كم ان او ثم مع كل لا لم لن قد كان لي لك انا انت اريد ممكن the a an is are of to in on for and or how what why when with my your me do does it this that").split(" ").forEach(function (w) { STOP[w] = 1; });
  function norm(s) { return s.toLowerCase().replace(/[\u064B-\u0652\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه"); }
  function words(s) {
    return (norm(s).match(/[a-z0-9_]+|[\u0621-\u064A\u0660-\u0669]+/g) || []).filter(function (w) { return w.length > 1 && !STOP[w]; })
      .map(function (w) { return /[\u0621-\u064A]/.test(w) && w.length > 4 ? w.replace(/^(وال|بال|كال|فال|لل|ال)/, "").replace(/(ات|ون|ين|ها|هم|ه)$/, "") : w; });
  }
  function buildIndex(docs) {         // docs: [{name,text}]
    var C = [], df = Object.create(null), total = 0;
    docs.forEach(function (d) {
      for (var i = 0; i < d.text.length;) {
        var e = Math.min(d.text.length, i + 900);
        if (e < d.text.length) { var c = d.text.lastIndexOf("\n", e); if (c > i + 450) e = c; }
        var t = d.text.slice(i, e), w = words(t), tf = Object.create(null);
        w.forEach(function (x) { tf[x] = (tf[x] || 0) + 1; }); for (var k in tf) df[k] = (df[k] || 0) + 1;
        C.push({ name: d.name, text: t, tf: tf, len: w.length }); total += w.length;
        if (e >= d.text.length) break; i = Math.max(i + 1, e - 120);
      }
    });
    return { C: C, df: df, avg: total / (C.length || 1) || 1 };
  }
  function search(ix, q, k) {
    var Q = words(q).filter(function (w, i, a) { return a.indexOf(w) === i; }), N = ix.C.length; if (!Q.length || !N) return [];
    var idf = {}, all = 0; Q.forEach(function (w) { var d = ix.df[w] || 0; idf[w] = Math.log(1 + (N - d + 0.5) / (d + 0.5)); all += idf[w]; });
    return ix.C.map(function (c) {
      var s = 0, hit = 0; Q.forEach(function (w) { var f = c.tf[w]; if (f) { hit += idf[w]; s += idf[w] * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * c.len / ix.avg)); } });
      return { c: c, s: s, cover: all ? hit / all : 0 };
    }).filter(function (x) { return x.cover >= 0.3; }).sort(function (a, b) { return b.s - a.s; }).slice(0, k || 6).map(function (x) { return x.c; });
  }
  function safeName(n) {
    n = String(n || "ملف").replace(/[\/\\\u0000-\u001f\u007f]/g, "-").replace(/^[.\s]+/, "").trim() || "ملف";
    var ok = /\.(md|txt)$/i.exec(n), stem = ok ? n.slice(0, -ok[0].length) : n; return Array.from(stem).slice(0, 90).join("").slice(0, 100) + (ok ? ok[0].toLowerCase() : ".txt");
  }

  var api = { create: create, chatPath: chatPath, chatsOf: chatsOf, parseMemory: parseMemory, formatMemory: formatMemory, factFrom: factFrom, looksSecret: looksSecret, buildIndex: buildIndex, search: search, safeName: safeName, MAX_FILE: MAX_FILE, MAX_FACTS: MAX_FACTS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.NMABrain = api;
})(typeof window !== "undefined" ? window : globalThis);
