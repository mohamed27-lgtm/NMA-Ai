#!/usr/bin/env python3
"""يولّد الأيقونة المتجهية assets/mark.svg من شكل الدماغ في assets/logo.jpg: شبكة عقد وخطوط + موجة NMA.
يُشغَّل يدويًا عند تغيير الشعار (يحتاج numpy, scipy, opencv). الناتج ثابت (بذرة عشوائية ثابتة)."""
import os, numpy as np, cv2
from scipy import ndimage as ndi
from scipy.spatial import Delaunay

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
im = cv2.imread(os.path.join(ROOT, "assets", "logo.jpg"))
g = cv2.GaussianBlur(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype("float32"), (0, 0), 6); g[640:] = 0
m = cv2.morphologyEx((g > 62).astype("uint8"), cv2.MORPH_CLOSE, np.ones((25, 25), np.uint8))
m = ndi.binary_fill_holes(m).astype("uint8")
n, lab, st, _ = cv2.connectedComponentsWithStats(m); m = (lab == 1 + np.argmax(st[1:, 4])).astype("uint8")
m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((15, 15), np.uint8))
m = cv2.GaussianBlur(m.astype("float32"), (0, 0), 9) > 0.5            # حواف أنعم
m = m.astype("uint8")
ys, xs = np.nonzero(m); x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
cx, cy = (x0 + x1) / 2, (y0 + y1) / 2

cnt = max(cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)[0], key=cv2.contourArea)[:, 0, :].astype(float)
# عقد الحافة بمسافات متساوية تقريبًا
d = np.r_[0, np.cumsum(np.hypot(*np.diff(np.vstack([cnt, cnt[:1]]), axis=0).T))]
STEP = 58; k = int(d[-1] // STEP)
edge = np.array([np.array([np.interp(t, d, np.r_[cnt[:, 0], cnt[0, 0]]), np.interp(t, d, np.r_[cnt[:, 1], cnt[0, 1]])]) for t in np.linspace(0, d[-1], k, endpoint=False)])
# عقد داخلية: رمي نقاط بمسافة دنيا
inner_mask = cv2.erode(m, np.ones((71, 71), np.uint8))
rng = np.random.default_rng(7); pts = list(edge)
cand = np.argwhere(inner_mask > 0)[:, ::-1]
for i in rng.permutation(len(cand)):
    p = cand[i].astype(float)
    if all(np.hypot(*(p - q)) > 80 for q in pts): pts.append(p)
pts = np.array(pts)
tri = Delaunay(pts); edges = set()
for s in tri.simplices:
    for a, b in ((0, 1), (1, 2), (0, 2)):
        i, j = sorted((s[a], s[b])); edges.add((i, j))
keep = []
for i, j in edges:
    p, q = pts[i], pts[j]; mid = (p + q) / 2
    if np.hypot(*(p - q)) < 135 and m[int(mid[1]), int(mid[0])]: keep.append((i, j))

# تحويل إلى فضاء 0..640 مع توسيط
S = 640; sc = 600 / max(x1 - x0, y1 - y0)
T = lambda p: ((p[0] - cx) * sc + S / 2, (p[1] - cy) * sc + S / 2 - 8)
def smooth_path(P):                                                        # Catmull-Rom مغلق
    P = [T(p) for p in P]; n = len(P); out = "M%.1f %.1f" % P[0]
    for i in range(n):
        p0, p1, p2, p3 = P[i - 1], P[i], P[(i + 1) % n], P[(i + 2) % n]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6); c2 = (p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6)
        out += "C%.1f %.1f %.1f %.1f %.1f %.1f" % (*c1, *c2, *p2)
    return out + "Z"
outline = smooth_path(edge)
lines = "".join("M%.1f %.1fL%.1f %.1f" % (*T(pts[i]), *T(pts[j])) for i, j in keep)
dots = "".join('<circle cx="%.1f" cy="%.1f" r="%.1f"/>' % (*T(p), 9 if i < len(edge) else 10.5) for i, p in enumerate(pts))
wave = "M168 372C186 262 246 262 262 372C278 262 346 262 362 372C378 282 430 282 472 372"
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {S} {S}">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3f8bff"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient>
<linearGradient id="w" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#5aa0ff"/><stop offset="1" stop-color="#9b7bff"/></linearGradient>
<radialGradient id="f" cx=".5" cy=".45" r=".6"><stop offset="0" stop-color="#5aa0ff" stop-opacity=".22"/><stop offset="1" stop-color="#8b5cf6" stop-opacity=".06"/></radialGradient>
</defs>
<path d="{outline}" fill="url(#f)" stroke="url(#g)" stroke-width="14" stroke-linejoin="round"/>
<path d="{lines}" stroke="url(#g)" stroke-width="5.5" stroke-linecap="round" opacity=".72" fill="none"/>
<g fill="url(#g)">{dots}</g>
<path d="{wave}" stroke="#fff" stroke-opacity=".0" fill="none"/>
<path d="{wave}" stroke="url(#w)" stroke-width="28" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
<path d="{wave}" stroke="#fff" stroke-opacity=".55" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
</svg>'''
open(os.path.join(ROOT, "assets", "mark.svg"), "w").write(svg)
print("nodes", len(pts), "edges", len(keep), "bytes", len(svg))
