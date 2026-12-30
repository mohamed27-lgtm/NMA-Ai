// اختبار دماغ GitHub: الخادم (بـ GitHub وهمي) ودوال التطبيق (الذاكرة والبحث). التشغيل: node tests/brain.test.js
const assert = require("assert"), path = require("path"), { pathToFileURL } = require("url");
const fakeGitHub = require("./fake-github.js"), B = require("../www/brain.js");
const REPO = "me/NMA-Ai", ENV = { BRAIN_TOKEN: "ght_SECRET", BRAIN_REPO: REPO, OWNER_EMAIL: " Me@X.com " };
const OWNER = { id: "u1", email: "me@x.com", emailVerified: true };
let gh; globalThis.fetch = (u, i) => { assert.ok(String(u).startsWith("https://api.github.com/"), "طلب غير متوقع: " + u); return gh.handle(u, i); };
let pass = 0;
let reset = () => {};
async function t(name, fn) { reset(); gh = fakeGitHub(REPO, "ght_SECRET"); try { await fn(); pass++; console.log("  ✔", name); } catch (e) { console.log("  ✘", name, "\n    ", e && e.stack || e); process.exitCode = 1; } }

(async () => {
  const W = await import(pathToFileURL(path.join(__dirname, "../worker/src/brain.js")).href);
  reset = W.resetPrivacy;
  const { handle } = await import(pathToFileURL(path.join(__dirname, "../worker/src/index.js")).href);
  const call = async (p, body, user = OWNER, env = ENV) => {
    const url = new URL("https://w.test/v1/brain" + p), res = await W.handleBrain(new Request(url, body ? { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) } : {}), env, url, user, {});
    const txt = await res.text(); let j = null; try { j = JSON.parse(txt); } catch (e) { /* نص */ } return { status: res.status, j, txt };
  };
  console.log("اختبارات الدماغ:");
  await t("المالك وحده: غيره وغير المفعّل وبلا OWNER_EMAIL لا يصلون، ولا يُلمس GitHub", async () => {
    for (const [u, e] of [[{ ...OWNER, email: "other@x.com" }, ENV], [{ ...OWNER, emailVerified: false }, ENV], [null, ENV], [OWNER, { ...ENV, OWNER_EMAIL: "" }], [{ ...OWNER, email: "" }, { ...ENV, OWNER_EMAIL: "" }]]) {
      assert.deepStrictEqual((await call("", null, u, e)).j, { owner: false, enabled: false, files: [] });
      assert.strictEqual((await call("/commit", { put: [{ path: "memory.md", content: "x" }] }, u, e)).status, 403);
      assert.strictEqual((await call("/file?sha=" + "a".repeat(40), null, u, e)).status, 403);
    }
    assert.strictEqual(gh.log.length, 0);
    assert.deepStrictEqual((await call("", null, OWNER, { OWNER_EMAIL: "me@x.com" })).j, { owner: true, enabled: false, files: [] });
  });
  await t("بلا حسابات Firebase يبقى الدماغ مغلقًا عبر المسار الحقيقي", async () => {
    const r = await handle(new Request("https://w.test/v1/brain", { headers: { "cf-connecting-ip": "1.1.1.1" } }), ENV);
    assert.deepStrictEqual(await r.json(), { owner: false, enabled: false, files: [] });
    const c = await handle(new Request("https://w.test/v1/brain/commit", { method: "POST", body: "{}", headers: { "cf-connecting-ip": "1.1.1.1" } }), ENV); assert.strictEqual(c.status, 403);
  });
  await t("أول حفظ ينشئ فرع brain، ثم قراءة واستبدال وحذف في commit واحد", async () => {
    assert.deepStrictEqual((await call("")).j.files, []);
    let r = await call("/commit", { put: [{ path: "chats/a1~5.json", content: '{"title":"س"}' }, { path: "knowledge/ملاحظات.txt", content: "نص" }] });
    assert.deepStrictEqual(r.j.files.map(f => f.path).sort(), ["chats/a1~5.json", "knowledge/ملاحظات.txt"]);
    assert.ok(gh.files()["README.md"]);
    const sha = r.j.files.find(f => f.path === "chats/a1~5.json").sha, before = gh.commits.size;
    assert.strictEqual((await call("/file?sha=" + sha)).txt, '{"title":"س"}');
    r = await call("/commit", { put: [{ path: "chats/a1~9.json", content: "{}" }], del: ["chats/a1~5.json", "chats/none~1.json"] });
    assert.strictEqual(r.status, 200); assert.strictEqual(gh.commits.size, before + 1);
    assert.deepStrictEqual(Object.keys(gh.files()).filter(p => p.startsWith("chats")), ["chats/a1~9.json"]);
  });
  await t("تعديل متزامن من جهاز آخر لا يضيع", async () => {
    await call("/commit", { put: [{ path: "memory.md", content: "- أ" }] });
    gh.beforePatch = () => gh.edit("knowledge/k.md", "من جهاز آخر");
    assert.strictEqual((await call("/commit", { put: [{ path: "chats/z~1.json", content: "{}" }] })).status, 200);
    const f = gh.files(); assert.ok(f["chats/z~1.json"] && f["knowledge/k.md"] && f["memory.md"]);
  });
  await t("مسارات وأجسام غير صالحة مرفوضة", async () => {
    for (const p of ["../x.md", ".github/workflows/a.yml", "knowledge/../a.md", "knowledge/a/b.md", "knowledge/.hid.md", "worker/src/index.js", "chats/a.json", "memory.md/x", "knowledge/a.js", 5])
      assert.strictEqual((await call("/commit", { put: [{ path: p, content: "x" }] })).status, 400, String(p));
    assert.strictEqual((await call("/commit", { put: [], del: ["README.md"] })).status, 400);
    assert.strictEqual((await call("/commit", "not json")).status, 400);
    assert.strictEqual((await call("/file?sha=main")).status, 400);
    assert.strictEqual((await call("/commit", { put: [{ path: "memory.md", content: "x".repeat(1700000) }] })).status, 413);
    assert.strictEqual(gh.ref, null);
  });
  await t("أخطاء GitHub: رمز منتهٍ، بلا صلاحية، وقائمة مقتطعة لا تُعامل كحذف. ولا يتسرّب الرمز", async () => {
    let r = await call("", null, OWNER, { ...ENV, BRAIN_TOKEN: "ght_OLD" }); assert.strictEqual(r.status, 502); assert.ok(/BRAIN_TOKEN/.test(r.txt) && !/ght_/.test(r.txt));
    W.resetPrivacy(); gh.perms = false; r = await call(""); assert.strictEqual(r.status, 502); assert.ok(/صلاحية/.test(r.txt)); gh.perms = true;
    await call("/commit", { put: [{ path: "memory.md", content: "x" }] }); gh.truncated = true;
    assert.strictEqual((await call("")).status, 503);
  });
  await t("مستودع عام: لا قراءة ولا كتابة إطلاقًا. ومستودع فارغ: رسالة واضحة", async () => {
    gh.private = false;
    for (const r of [await call(""), await call("/commit", { put: [{ path: "memory.md", content: "سر" }] }), await call("/file?sha=" + "a".repeat(40))]) { assert.strictEqual(r.status, 502); assert.ok(/عام/.test(r.txt)); }
    assert.strictEqual(gh.blobs.size, 0); assert.ok(gh.log.every(x => x === "GET /repos/" + REPO));
    gh.private = true; gh.empty = true; const e = await call("/commit", { put: [{ path: "memory.md", content: "x" }] }); assert.strictEqual(e.status, 502); assert.ok(/README/.test(e.txt));
  });
  await t("الذاكرة: التقاط «تذكّر أن» دون الخلط مع الأسئلة، والأسرار مرفوضة، والتنسيق عكوس", async () => {
    assert.strictEqual(B.factFrom("تذكّر أن اسمي محمد"), "اسمي محمد"); assert.strictEqual(B.factFrom("تذكر: أبرمج بـ Flutter"), "أبرمج بـ Flutter");
    assert.strictEqual(B.factFrom("تذكر أنني أسكن في فاس"), "أنني أسكن في فاس"); assert.strictEqual(B.factFrom("remember that I use Python"), "I use Python");
    assert.strictEqual(B.factFrom("احفظ في ذاكرتك أن مشروعي لعبة كرة"), "مشروعي لعبة كرة");
    for (const q of ["تذكر لي أسماء لغات البرمجة", "هل تتذكر أن قلت لك؟", "remember me?", "كيف أتذكر الدوال", "تذكر"]) assert.strictEqual(B.factFrom(q), null, q);
    assert.ok(B.looksSecret("مفتاحي AIzaSyA1234567890abc") && B.looksSecret("كلمة السر هي 1234") && !B.looksSecret("أتعلم التشفير وكلمات السر"));
    const m = ["أ", "b - c", "نص * نجمة"]; assert.deepStrictEqual(B.parseMemory(B.formatMemory(m)), m); assert.deepStrictEqual(B.parseMemory(""), []);
  });
  await t("المحادثات: أحدث نسخة لكل محادثة، والأسماء الآمنة تقبلها قواعد الخادم", async () => {
    const c = B.chatsOf([{ path: "chats/x~3.json", sha: "a" }, { path: "chats/x~10.json", sha: "b" }, { path: "memory.md", sha: "c" }]);
    assert.deepStrictEqual(c, [{ id: "x", updated: 10, paths: ["chats/x~3.json", "chats/x~10.json"], sha: "b" }]);
    for (const n of ["تقرير.pdf", "../../etc/passwd", "a/b\\c.md", ".env", "", "x".repeat(300) + ".md", "😀".repeat(120) + ".txt", "Notes.MD"]) assert.ok(W.validPath("knowledge/" + B.safeName(n)), n);
    assert.ok(W.validPath(B.chatPath("mjz1abcd", 1798588077000)));
  });
  await t("البحث: يجد المقطع الصحيح بالعربية والإنجليزية ولا يرجع مقاطع لسؤال لا علاقة له", async () => {
    const filler = Array.from({ length: 400 }, (_, i) => "سطر عادي رقم " + i + " عن الطبخ والسفر").join("\n");
    const ix = B.buildIndex([{ name: "a.txt", text: filler + "\nمنفذ الخدمة أطلس هو 8443\n" + filler }, { name: "b.md", text: "The deploy script lives in tools/ship.sh and needs Node 20." }]);
    assert.ok(B.search(ix, "ما هو منفذ خدمة أطلس؟")[0].text.includes("8443")); assert.strictEqual(B.search(ix, "where is the deploy script?")[0].name, "b.md");
    assert.deepStrictEqual(B.search(ix, "اكتب لي لعبة الثعبان بلغة Python"), []); assert.deepStrictEqual(B.search(ix, "ما هو"), []); assert.deepStrictEqual(B.search(B.buildIndex([]), "x"), []);
  });
  console.log(`\n${pass} اختبارات ناجحة${process.exitCode ? " — مع إخفاقات" : ""}`);
})();
