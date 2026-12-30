/* GitHub وهمي في الذاكرة: يكفي لواجهة Git Data API التي يستعملها الدماغ. */
const crypto = require("crypto");
const sha1 = x => crypto.createHash("sha1").update(x).digest("hex");
module.exports = function fakeGitHub(repo, token) {
  const g = { blobs: new Map(), trees: new Map(), commits: new Map(), ref: null, log: [], beforePatch: null, perms: true, truncated: false, private: true, empty: false };
  const J = (s, o, h) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", ...(h || {}) } });
  const putBlob = c => { const s = sha1("blob" + c); g.blobs.set(s, c); return s; };
  const putTree = m => { const s = sha1("tree" + JSON.stringify([...m].sort())); g.trees.set(s, m); return s; };
  const putCommit = c => { const s = sha1("commit" + JSON.stringify(c) + g.commits.size); g.commits.set(s, c); return s; };
  g.files = () => { const t = g.ref ? g.trees.get(g.commits.get(g.ref).tree) : new Map(); return Object.fromEntries([...t].map(([p, s]) => [p, g.blobs.get(s)])); };
  // تعديل من خارج التطبيق (موقع GitHub أو جهاز آخر)
  g.edit = (path, content) => { const t = new Map(g.trees.get(g.commits.get(g.ref).tree)); if (content === null) t.delete(path); else t.set(path, putBlob(content)); g.ref = putCommit({ tree: putTree(t), parents: [g.ref], message: "خارجي" }); };
  g.handle = async (url, init = {}) => {
    const u = new URL(url), h = new Headers(init.headers), m = init.method || "GET", b = init.body ? JSON.parse(init.body) : null;
    g.log.push(m + " " + u.pathname);
    if (h.get("authorization") !== "Bearer " + token) return J(401, { message: "Bad credentials" });
    if (!h.get("user-agent")) return J(403, { message: "UA" });
    if (!u.pathname.startsWith("/repos/" + repo) || !g.perms) return J(404, { message: "Not Found" });
    const p = u.pathname.slice(("/repos/" + repo).length); let x;
    if (p === "") return J(200, { private: g.private });
    if (g.empty) return J(409, { message: "Git Repository is empty." });
    if (p === "/git/ref/heads/brain") return g.ref ? J(200, { object: { sha: g.ref } }) : J(404, {});
    if (p === "/git/refs" && m === "POST") { if (g.ref) return J(422, { message: "exists" }); g.ref = b.sha; return J(201, {}); }
    if (p === "/git/refs/heads/brain" && m === "PATCH") {
      if (g.beforePatch) { const f = g.beforePatch; g.beforePatch = null; f(); }
      if (g.commits.get(b.sha).parents[0] !== g.ref) return J(422, { message: "Update is not a fast forward" });
      g.ref = b.sha; return J(200, {});
    }
    if (p === "/git/trees" && m === "POST") {
      const t = new Map(b.base_tree ? g.trees.get(g.commits.get(b.base_tree).tree) : []);
      for (const e of b.tree) { if (e.sha === null) { if (!t.delete(e.path)) return J(422, { message: "GitRPC::BadObjectState" }); } else t.set(e.path, putBlob(e.content)); }
      return J(201, { sha: putTree(t) });
    }
    if (p === "/git/commits" && m === "POST") return J(201, { sha: putCommit(b) });
    if ((x = /^\/git\/trees\/([0-9a-f]{40})$/.exec(p))) { const t = g.trees.get(g.commits.get(x[1]).tree); return J(200, { truncated: g.truncated, tree: [...t].map(([path, sha]) => ({ path, sha, type: "blob", size: Buffer.byteLength(g.blobs.get(sha)) })) }); }
    if ((x = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(p))) return g.blobs.has(x[1]) ? new Response(g.blobs.get(x[1])) : J(404, {});
    return J(404, { message: "no route " + p });
  };
  return g;
};
