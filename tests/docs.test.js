// اختبار قراءة الملفات (docx/xlsx/pptx) في docs.js. التشغيل: node tests/docs.test.js
const assert = require("assert"), zlib = require("zlib"), path = require("path");
const docs = require(path.join(__dirname, "..", "www", "docs.js"));

function crc32(b) { let c, t = [], crc = ~0; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } for (const x of b) crc = t[(crc ^ x) & 255] ^ (crc >>> 8); return ~crc >>> 0; }
function zip(files, store) {   // files: {name: string}
  const parts = [], cd = []; let off = 0;
  for (const [name, str] of Object.entries(files)) {
    const raw = Buffer.from(str, "utf8"), data = store ? raw : zlib.deflateRawSync(raw), nm = Buffer.from(name), crc = crc32(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(store ? 0 : 8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    parts.push(lh, nm, data);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(store ? 0 : 8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    cd.push(ch, nm); off += 30 + nm.length + data.length;
  }
  const cdb = Buffer.concat(cd), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(cd.length / 2, 8); end.writeUInt16LE(cd.length / 2, 10); end.writeUInt32LE(cdb.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdb, end]);
}
const file = (buf, name) => ({ name, size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });

let pass = 0;
async function t(name, fn) { try { await fn(); pass++; console.log("  ✔", name); } catch (e) { console.log("  ✘", name, "\n    ", e && e.stack || e); process.exitCode = 1; } }

(async () => {
  console.log("اختبارات قراءة الملفات:");
  await t("docx: فقرات عربية وكيانات XML وجدول", async () => {
    const xml = '<w:document><w:body><w:p><w:r><w:t>مرحبا &amp; أهلا</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">سطر </w:t></w:r><w:r><w:t>ثانٍ</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>أ</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>ب</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>';
    const r = await docs.extract(file(zip({ "word/document.xml": xml }), "a.docx"));
    assert.ok(r.text.includes("مرحبا & أهلا")); assert.ok(r.text.includes("سطر ثانٍ")); assert.ok(/أ \|[\s\S]*ب/.test(r.text));
  });
  await t("xlsx: نصوص مشتركة وأرقام وخلايا فارغة وأسماء الأوراق وتنسيق CSV", async () => {
    const ss = '<sst><si><t>الاسم</t></si><si><t>a,b</t></si><si><r><t>Hel</t></r><r><t>lo</t></r></si></sst>';
    const wb = '<workbook><sheets><sheet name="مبيعات" sheetId="1" r:id="rId1"/><sheet name="Two" sheetId="2" r:id="rId2"/></sheets></workbook>';
    const s1 = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2"><v>42</v></c><c r="B2" t="inlineStr"><is><t>x</t></is></c><c r="C2" t="s"><v>2</v></c></row></sheetData></worksheet>';
    const s2 = '<worksheet><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>';
    const r = await docs.extract(file(zip({ "xl/sharedStrings.xml": ss, "xl/workbook.xml": wb, "xl/worksheets/sheet1.xml": s1, "xl/worksheets/sheet2.xml": s2 }), "a.xlsx"));
    assert.ok(r.text.includes("## مبيعات")); assert.ok(r.text.includes('الاسم,,"a,b"')); assert.ok(r.text.includes("42,x,Hello")); assert.ok(r.text.includes("## Two\n7"));
  });
  await t("pptx: الشرائح بالترتيب الرقمي (slide2 قبل slide10)", async () => {
    const sl = t => '<p:sld><a:p><a:r><a:t>' + t + '</a:t></a:r></a:p></p:sld>';
    const r = await docs.extract(file(zip({ "ppt/slides/slide10.xml": sl("عاشرة"), "ppt/slides/slide2.xml": sl("ثانية") }), "a.pptx"));
    assert.ok(r.text.indexOf("ثانية") < r.text.indexOf("عاشرة")); assert.ok(r.text.includes("شريحة 1") && r.text.includes("شريحة 2"));
  });
  await t("zip بلا ضغط (stored) واقتطاع النص الطويل", async () => {
    const xml = '<w:p><w:r><w:t>' + "س".repeat(500) + '</w:t></w:r></w:p>';
    const r = await docs.extract(file(zip({ "word/document.xml": xml }, true), "big.docx"), 100);
    assert.strictEqual(r.cut, true); assert.ok(r.text.includes("تم اقتطاع"));
  });
  await t("أخطاء: ملف ليس zip، فارغ، كبير جدًا، صيغة غير مدعومة", async () => {
    const code = async f => { try { await docs.extract(f); } catch (e) { return e.code; } return "none"; };
    assert.strictEqual(await code(file(Buffer.from("not a zip at all, just text....."), "x.docx")), "read");
    assert.strictEqual(await code(file(zip({ "word/document.xml": "<w:document/>" }), "e.docx")), "empty");
    assert.strictEqual(await code({ name: "h.docx", size: 30 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(1) }), "big");
    assert.strictEqual(await code(file(Buffer.from("x"), "old.doc")), "unsupported");
  });
  console.log(`\n${pass} اختبارات ناجحة`);
})();
