/* المصادقة عبر Firebase Authentication (بلا قاعدة بيانات في الخادم).
   - التطبيق يسجّل الدخول لدى Firebase مباشرة ويرسل رمز الهوية (ID token) في ترويسة Authorization.
   - الخادم يتحقق من توقيع الرمز (RS256 بمفاتيح Google العامة JWKS) ومن المُصدِر والجمهور (مشروعك) والصلاحية.
   - الدخول بـ Google: يتم في متصفح النظام ثم يعيد المستخدم برابط عميق يحمل رمزًا مشفّرًا قصير العمر محميًا بـ PKCE،
     دون أي تخزين في الخادم (الرمز مشفّر AES-GCM بمفتاح مشتق من سر Google). */

const enc = new TextEncoder(), dec = new TextDecoder();
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const IDT_BASE = "https://identitytoolkit.googleapis.com/v1";
const APP_LINK = "nmaai://auth";

const b64u = {
  enc: bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  dec: s => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)),
};
const json = (s) => JSON.parse(dec.decode(b64u.dec(s)));

export function authConfigured(env) { return !!(env.FIREBASE_PROJECT_ID && env.FIREBASE_API_KEY); }
export function googleConfigured(env) { return authConfigured(env) && !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET); }

/* ---------- التحقق من رمز Firebase ---------- */
const keyCache = new Map();          // kid -> CryptoKey
let keysAt = 0, keysLoading = null;

async function loadKeys(force) {
  const now = Date.now();
  if (!force && keyCache.size && now - keysAt < 3600000) return;
  if (force && now - keysAt < 60000) return;                    // لا نعيد الجلب أكثر من مرة في الدقيقة
  if (!keysLoading) keysLoading = (async () => {
    const res = await fetch(JWKS_URL);
    if (!res.ok) throw new Error("jwks " + res.status);
    const j = await res.json();
    keyCache.clear();
    for (const k of j.keys || []) {
      if (k.kty !== "RSA" || !k.kid) continue;
      keyCache.set(k.kid, await crypto.subtle.importKey("jwk", { kty: k.kty, n: k.n, e: k.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
    }
    keysAt = Date.now();
  })().finally(() => { keysLoading = null; });
  await keysLoading;
}

/** المستخدم من ترويسة Authorization، أو null إن كان الرمز مفقودًا/غير صالح. يرمي خطأً إن تعذّر جلب مفاتيح Google. */
export async function authUser(req, env) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") || "");
  if (!m) return null;
  const parts = m[1].trim().split(".");
  if (parts.length !== 3) return null;
  let header, p;
  try { header = json(parts[0]); p = json(parts[1]); } catch (e) { return null; }
  if (!header || header.alg !== "RS256" || !header.kid) return null;
  await loadKeys(false);
  let key = keyCache.get(header.kid);
  if (!key) { await loadKeys(true); key = keyCache.get(header.kid); }
  if (!key) return null;
  let ok = false;
  try { ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u.dec(parts[2]), enc.encode(parts[0] + "." + parts[1])); } catch (e) { return null; }
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000), pid = env.FIREBASE_PROJECT_ID;
  if (p.aud !== pid || p.iss !== "https://securetoken.google.com/" + pid) return null;
  if (!(p.exp > now) || !(p.iat <= now + 300) || typeof p.sub !== "string" || !p.sub) return null;
  return {
    id: p.sub, email: p.email || "", name: p.name || "", emailVerified: p.email_verified === true,
    google: !!(p.firebase && p.firebase.sign_in_provider === "google.com"),
  };
}

/* ---------- الدخول بـ Google ---------- */
async function secretBytes(env, label) {
  return crypto.subtle.digest("SHA-256", enc.encode("nma-v3:" + label + ":" + env.GOOGLE_CLIENT_SECRET));
}
const hmacKey = async (env, usage) => crypto.subtle.importKey("raw", await secretBytes(env, "hmac"), { name: "HMAC", hash: "SHA-256" }, false, usage);
const aesKey = async (env, usage) => crypto.subtle.importKey("raw", await secretBytes(env, "aes"), "AES-GCM", false, usage);

async function sha256b64u(text) { return b64u.enc(await crypto.subtle.digest("SHA-256", enc.encode(text))); }
function sameText(a, b) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function signState(env, payload) {
  const body = b64u.enc(enc.encode(JSON.stringify(payload)));
  return "s1." + body + "." + b64u.enc(await crypto.subtle.sign("HMAC", await hmacKey(env, ["sign"]), enc.encode("s1." + body)));
}
async function readState(env, st) {
  const parts = String(st || "").split(".");
  if (parts.length !== 3 || parts[0] !== "s1") return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await hmacKey(env, ["verify"]), b64u.dec(parts[2]), enc.encode("s1." + parts[1])))) return null;
    const p = json(parts[1]);
    return p && p.exp > Date.now() / 1000 ? p : null;
  } catch (e) { return null; }
}

async function seal(env, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env, ["encrypt"]), enc.encode(JSON.stringify(obj)));
  return b64u.enc(iv) + "." + b64u.enc(ct);
}
async function unseal(env, code) {
  const [iv, ct] = String(code || "").split(".");
  if (!iv || !ct) return null;
  try { return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64u.dec(iv) }, await aesKey(env, ["decrypt"]), b64u.dec(ct)))); } catch (e) { return null; }
}

function reply(status, data, cors, extra) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...cors, ...(extra || {}) } });
}
const fail = (status, message, cors) => reply(status, { error: { message } }, cors);

function page(title, message, link, cors) {
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#faf9f5;color:#1f1e1d;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center}
a{display:inline-block;margin-top:18px;background:#b5532f;color:#fff;padding:13px 26px;border-radius:14px;text-decoration:none;font-weight:600}</style></head>
<body><div><h2>${esc(title)}</h2><p>${esc(message)}</p><a href="${esc(link)}">العودة إلى التطبيق</a></div>
<script>setTimeout(function(){location.href=${JSON.stringify(link)}},300)</script></body></html>`;
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...cors } });
}

async function googleStart(env, url, cors) {
  if (!googleConfigured(env)) return page("غير متاح", "الدخول بـ Google غير مفعّل حاليًا.", APP_LINK + "?error=disabled", cors);
  const ch = url.searchParams.get("challenge") || "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(ch)) return page("طلب غير صالح", "تعذّر بدء الدخول. ارجع إلى التطبيق وحاول مجددًا.", APP_LINK + "?error=bad", cors);
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: url.origin + "/auth/google/callback", response_type: "code",
    scope: "openid email profile", state: await signState(env, { ch, exp: Math.floor(Date.now() / 1000) + 600 }),
    prompt: "select_account", access_type: "online",
  });
  return new Response(null, { status: 302, headers: { location: "https://accounts.google.com/o/oauth2/v2/auth?" + q, "cache-control": "no-store" } });
}

async function googleCallback(env, url, cors) {
  const back = k => page("تعذّر تسجيل الدخول", "لم يكتمل الدخول بـ Google. ارجع إلى التطبيق وحاول مجددًا.", APP_LINK + "?error=" + k, cors);
  if (!googleConfigured(env)) return back("disabled");
  if (url.searchParams.get("error")) return back("denied");
  const st = await readState(env, url.searchParams.get("state")), code = url.searchParams.get("code");
  if (!st || !code) return back("state");
  let idToken;
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: url.origin + "/auth/google/callback", grant_type: "authorization_code" }),
    });
    if (!res.ok) return back("token");
    idToken = String((await res.json()).id_token || "");
    const c = json(idToken.split(".")[1] || "");           // وصل مباشرة من Google عبر TLS
    const okIss = c.iss === "https://accounts.google.com" || c.iss === "accounts.google.com";
    if (!okIss || c.aud !== env.GOOGLE_CLIENT_ID || !(c.email_verified === true || c.email_verified === "true")) return back("claims");
  } catch (e) { return back("token"); }
  // نسلّم رمز Google إلى Firebase ليُنشئ/يجد المستخدم ويعيد رموزه
  let fb;
  try {
    const res = await fetch(IDT_BASE + "/accounts:signInWithIdp?key=" + encodeURIComponent(env.FIREBASE_API_KEY), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ postBody: "id_token=" + idToken + "&providerId=google.com", requestUri: url.origin, returnIdpCredential: true, returnSecureToken: true }),
    });
    if (!res.ok) return back("firebase");
    fb = await res.json();
    if (!fb.idToken || !fb.refreshToken || !fb.localId) return back("firebase");
  } catch (e) { return back("firebase"); }
  const sealed = await seal(env, {
    ch: st.ch, exp: Math.floor(Date.now() / 1000) + 120,
    t: { idToken: fb.idToken, refreshToken: fb.refreshToken, expiresIn: fb.expiresIn, uid: fb.localId, email: fb.email || "", name: fb.displayName || "", emailVerified: fb.emailVerified !== false },
  });
  return page("تم تسجيل الدخول", "ارجع إلى التطبيق لإكمال الدخول.", APP_LINK + "?code=" + sealed, cors);
}

async function googleExchange(req, env, cors) {
  if (!googleConfigured(env)) return fail(404, "الدخول بـ Google غير مفعّل.", cors);
  let body; try { body = await req.json(); } catch (e) { return fail(400, "الطلب غير صالح.", cors); }
  const code = String((body && body.code) || ""), verifier = String((body && body.verifier) || "");
  if (code.length > 6000 || !/^[A-Za-z0-9_-]{32,128}$/.test(verifier)) return fail(400, "الطلب غير صالح.", cors);
  const p = await unseal(env, code);
  if (!p || p.exp < Date.now() / 1000 || !sameText(await sha256b64u(verifier), p.ch)) return fail(401, "انتهت صلاحية رمز الدخول. حاول مرة أخرى.", cors);
  return reply(200, p.t, cors);
}

export async function handleAuth(req, env, url, cors) {
  if (url.pathname === "/auth/google/start" && req.method === "GET") return googleStart(env, url, cors);
  if (url.pathname === "/auth/google/callback" && req.method === "GET") return googleCallback(env, url, cors);
  if (url.pathname === "/auth/google/exchange" && req.method === "POST") return googleExchange(req, env, cors);
  return fail(404, "المسار غير موجود.", cors);
}
