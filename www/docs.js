/* قراءة الملفات في الجهاز (بلا رفعها لأي مكان): Word وExcel وPowerPoint وPDF → نص عادي.
   docx/xlsx/pptx ملفات zip من XML: نفكّها بـ DecompressionStream. PDF عبر pdf.js المحمّلة عند الحاجة من vendor/. */
(function (root) {
  "use strict";
  var MAX_ZIP = 25 * 1024 * 1024;   // لا نفتح ملفات أكبر من هذا الحجم

  function u16(d, o) { return d.getUint16(o, true); }
  function u32(d, o) { return d.getUint32(o, true); }

  async function inflate(bytes) {
    var ds = new DecompressionStream("deflate-raw");
    var w = ds.writable.getWriter(); w.write(bytes); w.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }

  // يُرجع { اسم_الملف: () => Promise<Uint8Array> } دون فك كل شيء مسبقًا
  function readZip(buf) {
    var d = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), eocd = -1;
    for (var i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (u32(d, i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("zip");
    var count = u16(d, eocd + 10), p = u32(d, eocd + 16), files = {};
    for (var n = 0; n < count; n++) {
      if (u32(d, p) !== 0x02014b50) break;
      var method = u16(d, p + 10), csize = u32(d, p + 20), nlen = u16(d, p + 28), elen = u16(d, p + 30), clen = u16(d, p + 32), off = u32(d, p + 42);
      var name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
      (function (method, csize, off) {
        files[name] = async function () {
          var ln = u16(d, off + 26), le = u16(d, off + 28), start = off + 30 + ln + le, raw = buf.subarray(start, start + csize);
          if (method === 0) return raw;
          if (method === 8) return inflate(raw);
          throw new Error("method");
        };
      })(method, csize, off);
      p += 46 + nlen + elen + clen;
    }
    return files;
  }

  function unent(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, function (_, e) {
      if (e[0] === "#") { var c = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(c); } catch (x) { return ""; } }
      return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()];
    });
  }
  async function text(files, name) { return files[name] ? new TextDecoder("utf-8").decode(await files[name]()) : ""; }
  function numSort(a, b) { return (parseInt(a.match(/(\d+)\.xml$/)[1], 10)) - (parseInt(b.match(/(\d+)\.xml$/)[1], 10)); }

  async function docx(files) {
    var xml = await text(files, "word/document.xml"), out = "";
    xml.replace(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<\/w:p>|<w:tab\/>|<w:br\/>|<\/w:tc>|<\/w:tr>/g, function (m, t) {
      if (t != null) out += unent(t);
      else if (m === "</w:p>" || m === "<w:br/>" || m === "</w:tr>") out += "\n";
      else if (m === "</w:tc>") out = out.replace(/\n$/, "") + " | ";
      else out += "\t";
      return m;
    });
    out = out.replace(/ \| \n/g, "\n");
    return out.replace(/\n{3,}/g, "\n\n").trim();
  }

  function colIndex(ref) { var m = /^([A-Z]+)/.exec(ref || ""), n = 0; if (!m) return 0; for (var i = 0; i < m[1].length; i++) n = n * 26 + m[1].charCodeAt(i) - 64; return n - 1; }
  function csv(v) { return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }

  async function xlsx(files, limit) {
    var shared = [], ss = await text(files, "xl/sharedStrings.xml");
    ss.replace(/<si>([\s\S]*?)<\/si>/g, function (_, si) { var t = ""; si.replace(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g, function (m, x) { t += unent(x); return m; }); shared.push(t); return _; });
    var names = [], wb = await text(files, "xl/workbook.xml");
    wb.replace(/<sheet\s[^>]*?name="([^"]*)"/g, function (m, n) { names.push(unent(n)); return m; });
    var sheets = Object.keys(files).filter(function (k) { return /^xl\/worksheets\/sheet\d+\.xml$/.test(k); }).sort(numSort), out = "";
    for (var si = 0; si < sheets.length && out.length < limit; si++) {
      var xml = await text(files, sheets[si]);
      out += (out ? "\n\n" : "") + "## " + (names[si] || "Sheet" + (si + 1)) + "\n";
      var rows = xml.match(/<row[\s>][\s\S]*?<\/row>/g) || [];
      for (var r = 0; r < rows.length && out.length < limit; r++) {
        var cells = [];
        rows[r].replace(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, function (m, attrs, inner) {
          var ref = (/r="([A-Z]+\d+)"/.exec(attrs) || [])[1], t = (/t="([^"]+)"/.exec(attrs) || [])[1], v = "";
          var vm = /<v>([^<]*)<\/v>/.exec(inner || "");
          if (t === "s" && vm) v = shared[+vm[1]] || "";
          else if (t === "inlineStr") { (inner || "").replace(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g, function (mm, x) { v += unent(x); return mm; }); }
          else if (vm) v = unent(vm[1]);
          cells[colIndex(ref)] = csv(v); return m;
        });
        var line = Array.from(cells, function (c) { return c == null ? "" : c; }).join(",");
        if (line.replace(/,/g, "")) out += line + "\n";
      }
    }
    return out.trim();
  }

  async function pptx(files) {
    var slides = Object.keys(files).filter(function (k) { return /^ppt\/slides\/slide\d+\.xml$/.test(k); }).sort(numSort), out = "";
    for (var i = 0; i < slides.length; i++) {
      var xml = await text(files, slides[i]), t = "";
      xml.replace(/<a:t>([^<]*)<\/a:t>|<\/a:p>/g, function (m, x) { t += x != null ? unent(x) : "\n"; return m; });
      out += (out ? "\n\n" : "") + "--- شريحة " + (i + 1) + " ---\n" + t.trim();
    }
    return out.trim();
  }

  var pdfLoading = null;
  function loadPdfJs() {
    if (root.pdfjsLib) return Promise.resolve(root.pdfjsLib);
    if (!pdfLoading) pdfLoading = new Promise(function (ok, no) {
      var s = document.createElement("script"); s.src = "vendor/pdf.min.js";
      s.onload = function () { if (root.pdfjsLib) { root.pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js"; ok(root.pdfjsLib); } else no(new Error("pdfjs")); };
      s.onerror = function () { pdfLoading = null; no(new Error("pdfjs")); };
      document.head.appendChild(s);
    });
    return pdfLoading;
  }
  async function pdf(buf, limit) {
    var lib = await loadPdfJs(), doc = await lib.getDocument({ data: buf }).promise, out = "";
    for (var p = 1; p <= Math.min(doc.numPages, 60) && out.length < limit; p++) {
      var tc = await (await doc.getPage(p)).getTextContent(), line = "";
      tc.items.forEach(function (it) { line += it.str + (it.hasEOL ? "\n" : " "); });
      out += (out ? "\n\n" : "") + line.replace(/[ \t]+\n/g, "\n").trim();
    }
    return out.trim();
  }

  // يُرجع {text, kind} أو يرمي خطأ message: big | empty | scan | unsupported | read
  async function extract(file, limit) {
    limit = limit || 15000;
    var name = file.name || "", ext = (/\.([a-z0-9]+)$/i.exec(name) || [])[1];
    ext = (ext || "").toLowerCase();
    if (file.size > MAX_ZIP) throw Object.assign(new Error("big"), { code: "big" });
    var buf = new Uint8Array(await file.arrayBuffer()), t = "";
    try {
      if (ext === "pdf") t = await pdf(buf, limit);
      else if (ext === "docx" || ext === "xlsx" || ext === "pptx") {
        var z = readZip(buf);
        t = ext === "docx" ? await docx(z) : ext === "xlsx" ? await xlsx(z, limit) : await pptx(z);
      } else throw Object.assign(new Error("unsupported"), { code: "unsupported" });
    } catch (e) { if (e && e.code) throw e; throw Object.assign(new Error("read"), { code: "read" }); }
    if (!t) throw Object.assign(new Error(ext === "pdf" ? "scan" : "empty"), { code: ext === "pdf" ? "scan" : "empty" });
    return { text: t.length > limit ? t.slice(0, limit) + "\n…(تم اقتطاع باقي الملف)" : t, cut: t.length > limit };
  }

  var api = { extract: extract, _readZip: readZip };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.NMADocs = api;
})(typeof window !== "undefined" ? window : globalThis);
