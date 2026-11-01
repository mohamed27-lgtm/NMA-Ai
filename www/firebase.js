/* عميل Firebase (REST) بلا حزم: المصادقة بالبريد وكلمة المرور، تجديد الجلسة، ومزامنة المحادثات عبر Firestore.
   كل الدوال تُرجع Promise وترمي FBError برسالة عربية جاهزة للعرض. */
(function (root) {
  "use strict";
  function FBError(kind, message, code) { var e = new Error(message); e.name = "FBError"; e.kind = kind; e.code = code || ""; return e; }

  var MSG = {
    EMAIL_EXISTS: ["bad", "هذا البريد مسجّل مسبقًا. سجّل الدخول بدل إنشاء حساب."],
    INVALID_LOGIN_CREDENTIALS: ["bad", "البريد أو كلمة المرور غير صحيحة."],
    INVALID_PASSWORD: ["bad", "البريد أو كلمة المرور غير صحيحة."],
    EMAIL_NOT_FOUND: ["bad", "البريد أو كلمة المرور غير صحيحة."],
    INVALID_EMAIL: ["bad", "اكتب بريدًا إلكترونيًا صحيحًا."],
    MISSING_PASSWORD: ["bad", "اكتب كلمة المرور."],
    WEAK_PASSWORD: ["bad", "كلمة المرور ضعيفة: استخدم 8 أحرف على الأقل."],
    USER_DISABLED: ["bad", "تم تعطيل هذا الحساب."],
    TOO_MANY_ATTEMPTS_TRY_LATER: ["rate", "محاولات كثيرة. انتظر قليلًا ثم حاول مجددًا."],
    OPERATION_NOT_ALLOWED: ["bad", "هذه الطريقة غير مفعّلة بعد في الخدمة."],
    CREDENTIAL_TOO_OLD_LOGIN_REQUIRED: ["reauth", "لأسباب أمنية، سجّل الدخول من جديد ثم أعد المحاولة."],
    TOKEN_EXPIRED: ["session", "انتهت جلستك. سجّل الدخول من جديد."],
    INVALID_ID_TOKEN: ["session", "انتهت جلستك. سجّل الدخول من جديد."],
    USER_NOT_FOUND: ["session", "انتهت جلستك. سجّل الدخول من جديد."],
    INVALID_REFRESH_TOKEN: ["session", "انتهت جلستك. سجّل الدخول من جديد."]
  };

  async function call(url, opt) {
    var res;
    try { res = await fetch(url, opt); } catch (e) { throw FBError("network", "لا يوجد اتصال بالإنترنت. تحقق من الشبكة وحاول مجددًا."); }
    var j = null; try { j = await res.json(); } catch (e) { /* ليس JSON */ }
    if (res.ok) return j || {};
    var raw = (j && j.error && (j.error.message || j.error.status)) || "", code = String(raw).split(" ")[0].replace(/[^A-Z_]/g, "");
    if (/^WEAK_PASSWORD/.test(String(raw))) code = "WEAK_PASSWORD";
    if (MSG[code]) throw FBError(MSG[code][0], MSG[code][1], code);
    if (res.status === 401 || res.status === 403 && /PERMISSION_DENIED/.test(raw)) throw FBError(res.status === 401 ? "session" : "denied", res.status === 401 ? "انتهت جلستك. سجّل الدخول من جديد." : "لا صلاحية لهذه العملية. تحقق من إعدادات Firestore.", code);
    if (res.status === 404) throw FBError("notfound", "غير موجود.", code);
    if (res.status === 429) throw FBError("rate", "محاولات كثيرة. انتظر قليلًا ثم حاول مجددًا.", code);
    throw FBError(res.status >= 500 ? "server" : "bad", res.status >= 500 ? "خطأ مؤقت في الخدمة. حاول بعد قليل." : "تعذّر إتمام الطلب.", code);
  }
  function post(url, body) { return call(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); }

  function create(conf) {
    var key = encodeURIComponent(conf.apiKey), pid = encodeURIComponent(conf.projectId);
    var IDT = "https://identitytoolkit.googleapis.com/v1/accounts:";
    var FS = "https://firestore.googleapis.com/v1/projects/" + pid + "/databases/(default)/documents";

    function toSession(r, extra) {
      var s = {
        idToken: r.idToken || r.id_token, refreshToken: r.refreshToken || r.refresh_token,
        exp: Date.now() + (Number(r.expiresIn || r.expires_in) || 3600) * 1000,
        uid: r.localId || r.user_id || (extra && extra.uid) || "", email: r.email || "", name: r.displayName || "",
        emailVerified: r.emailVerified === true, google: false
      };
      if (extra) for (var k in extra) if (extra[k] !== undefined) s[k] = extra[k];
      return s;
    }
    async function lookup(idToken) {
      var r = await post(IDT + "lookup?key=" + key, { idToken: idToken });
      var u = r.users && r.users[0]; if (!u) throw FBError("session", "انتهت جلستك. سجّل الدخول من جديد.");
      return {
        uid: u.localId, email: u.email || "", name: u.displayName || "", emailVerified: u.emailVerified === true,
        google: (u.providerUserInfo || []).some(function (p) { return p.providerId === "google.com"; })
      };
    }
    // يجدّد الرمز؛ بعد تفعيل البريد يحمل الرمز الجديد إشارة التفعيل
    async function refresh(s) {
      var r = await call("https://securetoken.googleapis.com/v1/token?key=" + key, {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "grant_type=refresh_token&refresh_token=" + encodeURIComponent(s.refreshToken)
      });
      var n = toSession(r, { uid: s.uid });
      var info = await lookup(n.idToken);
      return Object.assign(n, info);
    }
    var api = {
      lookup: lookup, refresh: refresh,
      async signUp(name, email, password) {
        var r = await post(IDT + "signUp?key=" + key, { email: email, password: password, returnSecureToken: true });
        var s = toSession(r);
        try { var u = await post(IDT + "update?key=" + key, { idToken: s.idToken, displayName: name, returnSecureToken: false }); s.name = u.displayName || name; } catch (e) { s.name = name; }
        try { await api.sendVerify(s.idToken); } catch (e) { /* يمكنه إعادة الإرسال من الشاشة التالية */ }
        s.emailVerified = false; return s;
      },
      async signIn(email, password) {
        var r = await post(IDT + "signInWithPassword?key=" + key, { email: email, password: password, returnSecureToken: true });
        var s = toSession(r), info = await lookup(s.idToken);
        return Object.assign(s, info);
      },
      sendVerify: function (idToken) { return post(IDT + "sendOobCode?key=" + key, { requestType: "VERIFY_EMAIL", idToken: idToken }); },
      sendReset: function (email) { return post(IDT + "sendOobCode?key=" + key, { requestType: "PASSWORD_RESET", email: email }); },
      async updateName(idToken, name) { var r = await post(IDT + "update?key=" + key, { idToken: idToken, displayName: name, returnSecureToken: false }); return r.displayName || name; },
      remove: function (idToken) { return post(IDT + "delete?key=" + key, { idToken: idToken }); },

      /* ---------- Firestore: users/{uid}/chats/{id} = { title, updated, data(JSON) } ---------- */
      async listChats(s) {
        var out = [], tok = "";
        for (var guard = 0; guard < 20; guard++) {
          var r = await call(FS + "/users/" + encodeURIComponent(s.uid) + "/chats?pageSize=200" + (tok ? "&pageToken=" + encodeURIComponent(tok) : ""), { headers: { Authorization: "Bearer " + s.idToken } });
          (r.documents || []).forEach(function (d) {
            var f = d.fields || {}, id = d.name.split("/").pop(), data = null;
            try { data = JSON.parse((f.data && f.data.stringValue) || "null"); } catch (e) { /* تالف: نتجاهله */ }
            if (data && Array.isArray(data)) out.push({ id: id, title: (f.title && f.title.stringValue) || "محادثة", updated: Number(f.updated && f.updated.integerValue) || 0, messages: data });
          });
          tok = r.nextPageToken; if (!tok) break;
        }
        return out;
      },
      putChat: function (s, c) {
        return call(FS + "/users/" + encodeURIComponent(s.uid) + "/chats/" + encodeURIComponent(c.id), {
          method: "PATCH", headers: { Authorization: "Bearer " + s.idToken, "Content-Type": "application/json" },
          body: JSON.stringify({ fields: { title: { stringValue: String(c.title || "").slice(0, 200) }, updated: { integerValue: String(c.updated || 0) }, data: { stringValue: c.data } } })
        });
      },
      async delChat(s, id) {
        try { await call(FS + "/users/" + encodeURIComponent(s.uid) + "/chats/" + encodeURIComponent(id), { method: "DELETE", headers: { Authorization: "Bearer " + s.idToken } }); }
        catch (e) { if (e.kind !== "notfound") throw e; }
      }
    };
    return api;
  }
  var out = { create: create, FBError: FBError };
  if (typeof module !== "undefined" && module.exports) module.exports = out; else root.NMAFirebase = out;
})(typeof window !== "undefined" ? window : globalThis);
