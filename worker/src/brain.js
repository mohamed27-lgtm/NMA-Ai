/* دماغ المالك في GitHub: محادثاته وذاكرته وملفاته المعرفية، في فرع brain من مستودع خاص منفصل عن الكود (BRAIN_REPO).
   - يرفض القراءة والكتابة إن كان مستودع الدماغ عامًا، كي لا تُنشر المحادثات بالخطأ.
   - صاحب المشروع وحده يصل إليه: حساب Firebase ببريد مفعّل يطابق OWNER_EMAIL. بلا حسابات أو بلا OWNER_EMAIL يبقى مغلقًا.
   - رمز GitHub (BRAIN_TOKEN) يبقى سرًّا في الخادم ولا يصل إلى التطبيق.
   - المسارات محصورة: chats/<id>~<updated>.json و knowledge/<name>.(md|txt) و memory.md
   - كل حفظ = commit واحد، فلا يُفقد شيء ويمكن الرجوع إلى أي نسخة. */

const API = "https://api.github.com", BRANCH = "brain";
export const BRAIN_LIMITS = { maxBody: 1600000, maxFiles: 24, perMinute: 60 };
const README = "# دماغ نبراس\n\nهذا الفرع يحفظ بيانات المالك: `memory.md` (الذاكرة)، و`knowledge/` (الملفات المعرفية)، و`chats/` (المحادثات).\nيمكنك تعديل `memory.md` وملفات `knowledge/` من هنا مباشرة. لا تضع فيه مفاتيح ولا كلمات سر.\n";

export function brainConfigured(env) { return !!env.BRAIN_TOKEN && /^[\w.-]+\/[\w.-]+$/.test(env.BRAIN_REPO || ""); }
export function isOwner(user, env) {
  const own = String(env.OWNER_EMAIL || "").trim().toLowerCase();
  return !!(own && user && user.emailVerified && String(user.email || "").trim().toLowerCase() === own);
}
export function validPath(p) {
  return typeof p === "string" && (p === "memory.md"
    || /^chats\/[A-Za-z0-9_-]{1,40}~\d{1,16}\.json$/.test(p)
    || /^knowledge\/[^.\/\\\u0000-\u001f\u007f][^\/\\\u0000-\u001f\u007f]{0,110}\.(md|txt)$/.test(p));
}

function fail(status, message) { return Object.assign(new Error(message), { status }); }
async function gh(env, path, init = {}, ok404) {
  const res = await fetch(API + "/repos/" + env.BRAIN_REPO + path, {
    method: init.method || "GET",
    headers: { authorization: "Bearer " + env.BRAIN_TOKEN, accept: init.accept || "application/vnd.github+json", "user-agent": "nibras-brain", "x-github-api-version": "2022-11-28", ...(init.body ? { "content-type": "application/json" } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (res.ok || (ok404 && res.status === 404) || (init.soft && init.soft.includes(res.status))) return res;
  try { await res.body.cancel(); } catch (e) { /* تجاهل */ }
  if (res.status === 401) throw fail(502, "رمز GitHub غير صالح أو انتهت صلاحيته. جدّد السر BRAIN_TOKEN.");
  if (res.status === 409) throw fail(502, "مستودع الدماغ فارغ. أضف إليه ملف README من موقع GitHub ثم أعد المحاولة.");
  if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")) throw fail(429, "بلغنا حد GitHub مؤقتًا. حاول بعد قليل.");
  if (res.status === 403 || res.status === 404) throw fail(502, "رمز GitHub لا يملك صلاحية Contents (قراءة وكتابة) على المستودع.");
  throw fail(503, "تعذّر الوصول إلى GitHub مؤقتًا.");
}

const privacy = new Map();                 // المستودع -> وقت آخر تأكد من أنه خاص
async function assertPrivate(env) {
  if (Date.now() - (privacy.get(env.BRAIN_REPO) || 0) < 60000) return;
  if ((await (await gh(env, "")).json()).private !== true) throw fail(502, "مستودع الدماغ عام! اجعله خاصًا أولًا: لن أحفظ فيه بياناتك وهو مكشوف.");
  privacy.set(env.BRAIN_REPO, Date.now());
}
export function resetPrivacy() { privacy.clear(); }
async function headSha(env) {
  const res = await gh(env, "/git/ref/heads/" + BRANCH, {}, true);
  return res.status === 404 ? null : (await res.json()).object.sha;
}
async function createBranch(env) {
  const tree = await (await gh(env, "/git/trees", { method: "POST", body: { tree: [{ path: "README.md", mode: "100644", type: "blob", content: README }] } })).json();
  const c = await (await gh(env, "/git/commits", { method: "POST", body: { message: "إنشاء دماغ نبراس", tree: tree.sha, parents: [] } })).json();
  const r = await gh(env, "/git/refs", { method: "POST", body: { ref: "refs/heads/" + BRANCH, sha: c.sha }, soft: [422] });
  return r.ok ? c.sha : headSha(env);      // 422: أنشأه جهاز آخر في اللحظة نفسها
}
async function listAt(env, sha) {
  if (!sha) return [];
  const j = await (await gh(env, "/git/trees/" + sha + "?recursive=1")).json();
  if (j.truncated) throw fail(503, "ملفات الدماغ كثيرة جدًا لقراءتها دفعة واحدة.");   // قائمة ناقصة قد تُفهم حذفًا
  return (j.tree || []).filter(f => f.type === "blob" && validPath(f.path)).map(f => ({ path: f.path, sha: f.sha, size: f.size || 0 }));
}

async function commit(env, put, del) {
  for (let i = 0; i < 4; i++) {
    const head = await headSha(env) || await createBranch(env), now = await listAt(env, head), have = new Set(now.map(f => f.path));
    const tree = put.map(f => ({ path: f.path, mode: "100644", type: "blob", content: f.content }));
    for (const p of del) if (have.has(p) && !put.some(f => f.path === p)) tree.push({ path: p, mode: "100644", type: "blob", sha: null });
    if (!tree.length) return now;
    const t = await (await gh(env, "/git/trees", { method: "POST", body: { base_tree: head, tree } })).json();
    const kinds = [...new Set(tree.map(f => f.path.split("/")[0]))].map(k => ({ chats: "المحادثات", knowledge: "الملفات المعرفية", "memory.md": "الذاكرة" }[k]));
    const c = await (await gh(env, "/git/commits", { method: "POST", body: { message: "تحديث " + kinds.join(" و"), tree: t.sha, parents: [head] } })).json();
    const r = await gh(env, "/git/refs/heads/" + BRANCH, { method: "PATCH", body: { sha: c.sha, force: false }, soft: [409, 422] });
    if (r.ok) return listAt(env, c.sha);
    try { await r.body.cancel(); } catch (e) { /* سبقنا جهاز آخر: نعيد فوق نسخته */ }
  }
  throw fail(409, "حُفظ تعديل آخر في اللحظة نفسها. حاول من جديد.");
}

/** GET /v1/brain | GET /v1/brain/file?sha= | POST /v1/brain/commit {put:[{path,content}],del:[path]} */
export async function handleBrain(req, env, url, user, cors) {
  const out = (status, data) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...cors } });
  const err = (status, message) => out(status, { error: { message } });
  const owner = isOwner(user, env), path = url.pathname.slice("/v1/brain".length);
  if (path === "" && req.method === "GET" && (!owner || !brainConfigured(env))) return out(200, { owner, enabled: false, files: [] });
  if (!owner) return err(403, "هذه الميزة لصاحب المشروع فقط.");
  if (!brainConfigured(env)) return err(503, "التخزين في GitHub غير مضبوط بعد.");
  try {
    await assertPrivate(env);              // ويميّز أيضًا «الفرع غير موجود» عن «لا صلاحية»
    if (path === "" && req.method === "GET") return out(200, { owner, enabled: true, files: await listAt(env, await headSha(env)) });
    if (path === "/file" && req.method === "GET") {
      const sha = url.searchParams.get("sha") || "";
      if (!/^[0-9a-f]{40}$/.test(sha)) return err(400, "طلب غير صالح.");
      const res = await gh(env, "/git/blobs/" + sha, { accept: "application/vnd.github.raw+json" });
      return new Response(res.body, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...cors } });
    }
    if (path === "/commit" && req.method === "POST") {
      const raw = await req.text();
      if (raw.length > BRAIN_LIMITS.maxBody) return err(413, "حجم الحفظ كبير جدًا.");
      let b; try { b = JSON.parse(raw); } catch (e) { return err(400, "الجسم ليس JSON صالحًا."); }
      const put = (b && b.put) || [], del = (b && b.del) || [];
      if (!Array.isArray(put) || !Array.isArray(del) || put.length + del.length > BRAIN_LIMITS.maxFiles
        || !put.every(f => f && validPath(f.path) && typeof f.content === "string") || !del.every(validPath)) return err(400, "طلب غير صالح.");
      return out(200, { files: await commit(env, put, del) });
    }
  } catch (e) { return err(e && e.status || 503, e && e.status ? e.message : "تعذّر الوصول إلى GitHub مؤقتًا."); }
  return err(404, "المسار غير موجود.");
}
