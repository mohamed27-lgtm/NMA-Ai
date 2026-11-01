/* محرك الاستدلال: نفس معالجة Python و TF-IDF والانحدار اللوجستي، لكن بجافاسكربت ودون خادم. */
(function (root) {
  "use strict";

  var URL_RE = /https?:\/\/\S+|www\.\S+/g;
  var MENTION_RE = /@[\p{L}\p{N}_]+/gu;
  var DIACRITICS_RE = /[ؗ-ًؚ-ْٰـ]/g;
  var KEEP_RE = /[^ء-ي a-zA-Z0-9]/g;
  var REPEAT_RE = /(.)\1{2,}/gs;
  var SPACES_RE = /\s+/g;

  function normalize(text) {
    text = text.replace(URL_RE, " ").replace(MENTION_RE, " ");
    text = text.replace(/#/g, " ").replace(/_/g, " ").replace(/…/g, " ");
    text = text.replace(DIACRITICS_RE, "");
    text = text.replace(/[إأآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/ؤ/g, "و").replace(/ئ/g, "ي");
    text = text.replace(KEEP_RE, " ");
    text = text.replace(REPEAT_RE, "$1$1");
    return text.replace(SPACES_RE, " ").trim().toLowerCase();
  }

  function wordTerms(clean) {
    var toks = clean.split(" ").filter(function (t) { return t.length >= 2; });
    var out = toks.slice();
    for (var i = 0; i + 1 < toks.length; i++) out.push(toks[i] + " " + toks[i + 1]);
    return out;
  }

  // مطابق لـ sklearn: analyzer="char_wb" مع ngram_range=(2,5)
  function charTerms(clean) {
    var out = [], words = clean.split(" ").filter(Boolean);
    for (var k = 0; k < words.length; k++) {
      var w = " " + words[k] + " ", len = w.length;
      for (var n = 2; n <= 5; n++) {
        var offset = 0;
        out.push(w.substr(offset, n));
        while (offset + n < len) { offset++; out.push(w.substr(offset, n)); }
        if (offset === 0) break;
      }
    }
    return out;
  }

  function Engine(model) {
    this.m = model;
    this.index = {};
    var self = this;
    ["word", "char"].forEach(function (p) {
      var map = new Map(), terms = model[p].terms;
      for (var i = 0; i < terms.length; i++) map.set(terms[i], i);
      self.index[p] = map;
    });
  }

  // يرجع مجموع المساهمات ومساهمة كل ميزة (للتفسير)
  Engine.prototype._score = function (part, terms, keepDetail) {
    var map = this.index[part], P = this.m[part], counts = new Map();
    for (var i = 0; i < terms.length; i++) {
      var idx = map.get(terms[i]);
      if (idx !== undefined) counts.set(idx, (counts.get(idx) || 0) + 1);
    }
    var vals = [], sq = 0;
    counts.forEach(function (tf, idx) {
      var x = (1 + Math.log(tf)) * P.idf[idx];
      vals.push([idx, x]); sq += x * x;
    });
    var norm = Math.sqrt(sq), total = 0, detail = [];
    if (norm > 0) {
      for (var j = 0; j < vals.length; j++) {
        var c = (vals[j][1] / norm) * P.coef[vals[j][0]];
        total += c;
        if (keepDetail) detail.push({ word: P.terms[vals[j][0]], score: c });
      }
    }
    return { total: total, detail: detail };
  };

  Engine.prototype.predict = function (text) {
    var clean = normalize(text);
    if (clean.split(" ").filter(Boolean).length < 2) return { error: "short", cleaned: clean };
    var w = this._score("word", wordTerms(clean), true);
    var c = this._score("char", charTerms(clean), false);
    var z = this.m.intercept + w.total + c.total;
    var pPos = 1 / (1 + Math.exp(-z));
    var conf = Math.max(pPos, 1 - pPos);
    var label = conf < this.m.unsure_below ? "unsure" : (pPos >= 0.5 ? "positive" : "negative");
    var d = w.detail.sort(function (a, b) { return a.score - b.score; });
    return {
      label: label, pPositive: pPos, pNegative: 1 - pPos, confidence: conf, cleaned: clean,
      positive: d.filter(function (x) { return x.score > 0; }).reverse().slice(0, 5),
      negative: d.filter(function (x) { return x.score < 0; }).slice(0, 5)
    };
  };

  var api = { Engine: Engine, normalize: normalize };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.NMAEngine = api;
})(typeof window !== "undefined" ? window : globalThis);
