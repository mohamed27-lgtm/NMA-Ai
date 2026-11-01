/* حسابات المستخدمين: تسجيل، دخول، حذف. قاعدة Cloudflare D1 (الربط env.DB).
   - كلمات المرور: PBKDF2-SHA256 (100 ألف تكرار) مع ملح عشوائي لكل مستخدم، ولا تُخزَّن كما هي أبدًا.
   - الجلسة: رمز موقّع HMAC-SHA256 صالح 30 يومًا. مفتاح التوقيع يُولَّد تلقائيًا ويُحفظ في القاعدة.
   - إن لم تتوفر القاعدة تُعطَّل الحسابات ويعمل الخادم كما كان (بلا تسجيل دخول). */

const enc = new TextEncoder();
const TOKEN_DAYS = 30;
const PBKDF2_ITER = 100000;                       // أقصى قيمة تدعمها Workers

const b64u = {
  enc: bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  dec: s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)),
};

const hits = new Map();           // مفتاح -> [أوقات]  (تقييد المحاولات على مستوى النسخة)
function throttled(key, max, windowMs) {
  const now = Date.now(), arr = (hits.get(key) || []).filter(t => now - t < windowMs);
  arr.push(now); hits.set(key, arr);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
  return arr.length > max;
}

let schemaReady = false, secretCache = null;
const userCache = new Map();      // id -> { user, at }  (دقيقة واحدة)

async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)"),
  ]);
  schemaReady = true;
}

async function getSecret(env) {
  if (secretCache) return secretCache;
  await ensureSchema(env);
  let row = await env.DB.prepare("SELECT v FROM meta WHERE k = ?").bind("secret").first();
  if (!row) {
    const fresh = b64u.enc(crypto.getRandomValues(new Uint8Array(32)));
    await env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)").bind("secret", fresh).run();
    row = await env.DB.prepare("SELECT v FROM meta WHERE k = ?").bind("secret").first();   // قد يسبقك طلب آخر: اقرأ ما خُزِّن فعلًا
  }
  secretCache = row.v;
  return secretCache;
}

async function hmacKey(env, usage) {
  return crypto.subtle.importKey("raw", enc.encode(await getSecret(env)), { name: "HMAC", hash: "SHA-256" }, false, usage);
}

async function hashPassword(password, salt) {
  const k = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITER }, k, 256);
  return b64u.enc(bits);
}

function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function signToken(env, userId) {
  const now = Math.floor(Date.now() / 1000);
  const body = b64u.enc(enc.encode(JSON.stringify({ sub: userId, iat: now, exp: now + TOKEN_DAYS * 86400 })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env, ["sign"]), enc.encode("v1." + body));
  return "v1." + body + "." + b64u.enc(sig);
}

async function verifyToken(env, token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(env, ["verify"]), b64u.dec(parts[2]), enc.encode("v1." + parts[1]));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(b64u.dec(parts[1])));
    return p && typeof p.sub === "string" && p.exp > Date.now() / 1000 ? p : null;
  } catch (e) { return null; }
}

/** المستخدم الحالي من ترويسة Authorization، أو null (رمز مفقود/منتهي/حساب محذوف). */
export async function authUser(req, env) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") || "");
  if (!m) return null;
  const p = await verifyToken(env, m[1].trim());
  if (!p) return null;
  const hit = userCache.get(p.sub);
  if (hit && Date.now() - hit.at < 60000) return hit.user;
  const row = await env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?").bind(p.sub).first();
  if (!row) { userCache.delete(p.sub); return null; }
  const user = { id: row.id, email: row.email, name: row.name };
  userCache.set(p.sub, { user, at: Date.now() });
  return user;
}

function reply(status, data, cors, extra) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...cors, ...(extra || {}) } });
}
const fail = (status, message, cors, extra) => reply(status, { error: { message } }, cors, extra);

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

async function readJson(req) { try { return await req.json(); } catch (e) { return null; } }

export async function handleAuth(req, env, url, cors) {
  const ip = req.headers.get("cf-connecting-ip") || "unknown";
  const path = url.pathname;
  try {
    await ensureSchema(env);

    if (path === "/auth/me" && req.method === "GET") {
      const u = await authUser(req, env);
      return u ? reply(200, { user: u }, cors) : fail(401, "انتهت الجلسة. سجّل الدخول من جديد.", cors);
    }
    if (req.method !== "POST") return fail(404, "المسار غير موجود.", cors);

    const body = await readJson(req);
    if (!body || typeof body !== "object") return fail(400, "الطلب غير صالح.", cors);

    if (path === "/auth/signup") {
      if (throttled("su:" + ip, 5, 3600000)) return fail(429, "محاولات تسجيل كثيرة. حاول لاحقًا.", cors, { "retry-after": "600" });
      const name = String(body.name || "").trim().replace(/\s+/g, " "), email = String(body.email || "").trim().toLowerCase(), pw = String(body.password || "");
      if (name.length < 1 || name.length > 60) return fail(400, "اكتب اسمًا من 1 إلى 60 حرفًا.", cors);
      if (!EMAIL_RE.test(email) || email.length > 254) return fail(400, "البريد الإلكتروني غير صحيح.", cors);
      if (pw.length < 8) return fail(400, "كلمة المرور قصيرة: 8 أحرف على الأقل.", cors);
      if (pw.length > 128) return fail(400, "كلمة المرور طويلة جدًا.", cors);
      const salt = crypto.getRandomValues(new Uint8Array(16)), id = crypto.randomUUID();
      const hash = await hashPassword(pw, salt);
      try {
        await env.DB.prepare("INSERT INTO users (id, email, name, salt, hash, created) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(id, email, name, b64u.enc(salt), hash, Date.now()).run();
      } catch (e) {
        if (/unique|constraint/i.test(String(e && e.message))) return fail(409, "هذا البريد مسجّل مسبقًا. سجّل الدخول.", cors);
        throw e;
      }
      return reply(201, { token: await signToken(env, id), user: { id, email, name } }, cors);
    }

    if (path === "/auth/login") {
      const email = String(body.email || "").trim().toLowerCase(), pw = String(body.password || "");
      if (throttled("li:" + ip, 20, 600000) || throttled("le:" + email, 8, 600000)) return fail(429, "محاولات دخول كثيرة. انتظر بضع دقائق.", cors, { "retry-after": "300" });
      if (!email || !pw || pw.length > 128) return fail(401, "البريد أو كلمة المرور غير صحيحة.", cors);
      const row = await env.DB.prepare("SELECT id, email, name, salt, hash FROM users WHERE email = ?").bind(email).first();
      // نحسب التجزئة دائمًا كي لا يكشف الزمن وجود البريد
      const calc = await hashPassword(pw, row ? b64u.dec(row.salt) : new Uint8Array(16));
      if (!row || !sameBytes(calc, row.hash)) return fail(401, "البريد أو كلمة المرور غير صحيحة.", cors);
      return reply(200, { token: await signToken(env, row.id), user: { id: row.id, email: row.email, name: row.name } }, cors);
    }

    if (path === "/auth/delete") {
      const u = await authUser(req, env);
      if (!u) return fail(401, "انتهت الجلسة. سجّل الدخول من جديد.", cors);
      const row = await env.DB.prepare("SELECT id, email, name, salt, hash FROM users WHERE email = ?").bind(u.email).first();
      const pw = String(body.password || "");
      if (!row || !pw || pw.length > 128 || !sameBytes(await hashPassword(pw, b64u.dec(row.salt)), row.hash)) return fail(403, "كلمة المرور غير صحيحة.", cors);
      await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(u.id).run();
      userCache.delete(u.id);
      return reply(200, { ok: true }, cors);
    }

    return fail(404, "المسار غير موجود.", cors);
  } catch (e) {
    return fail(503, "خدمة الحسابات غير متاحة مؤقتًا. حاول بعد قليل.", cors);
  }
}
