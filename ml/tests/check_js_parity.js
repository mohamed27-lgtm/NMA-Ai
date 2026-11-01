// يقارن محرك JS بنتائج Python. يُستدعى من check_js_parity.py
const fs = require("fs");
const path = require("path");
const { Engine, normalize } = require(path.join(__dirname, "..", "..", "www", "engine.js"));
const model = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "www", "model.json"), "utf8"));
const cases = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const eng = new Engine(model);

let n = 0, maxDiff = 0, labelMismatch = 0, cleanMismatch = 0, shortMismatch = 0;
const bad = [];
for (const c of cases) {
  const r = eng.predict(c.text);
  if (c.short) { if (!r.error) { shortMismatch++; bad.push(["short", c.text]); } continue; }
  if (r.error) { shortMismatch++; bad.push(["short", c.text]); continue; }
  n++;
  if (r.cleaned !== c.clean) { cleanMismatch++; bad.push(["clean", c.text, c.clean, r.cleaned]); }
  const d = Math.abs(r.pPositive - c.p);
  maxDiff = Math.max(maxDiff, d);
  if ((r.pPositive >= 0.5) !== (c.p >= 0.5)) labelMismatch++;
}
console.log(`حالات مقارنة: ${n}`);
console.log(`أكبر فرق في الاحتمال: ${maxDiff.toExponential(2)}`);
console.log(`اختلاف في النص المنظَّف: ${cleanMismatch} | اختلاف في التصنيف: ${labelMismatch} | اختلاف في حالة النص القصير: ${shortMismatch}`);
bad.slice(0, 5).forEach(b => console.log("مثال:", JSON.stringify(b)));
const ok = cleanMismatch === 0 && labelMismatch === 0 && shortMismatch === 0 && maxDiff < 1e-3;
console.log(ok ? "✔ المحرك مطابق" : "✘ يوجد اختلاف");
process.exit(ok ? 0 : 1);
