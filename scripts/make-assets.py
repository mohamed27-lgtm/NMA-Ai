#!/usr/bin/env python3
"""يولّد من assets/logo.jpg: شارة التطبيق (www/logo.png) وأيقونات أندرويد وشاشة البداية.
الاستعمال: make-assets.py [مجلد res لأندرويد]"""
import os, sys
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SRC = Image.open(os.path.join(ROOT, "assets", "logo.jpg")).convert("RGB")
NAVY = (10, 23, 56)

def clean():
    """نسخة بلا كلمة nma-ai: نملأ الشريط بتدرّج بين السطر فوقه والسطر تحته."""
    import numpy as np
    arr = np.array(SRC).astype("float32")
    y0, y1 = 615, 780
    top, bot = arr[y0 - 1].copy(), arr[y1 + 1].copy()
    for y in range(y0, y1 + 1):
        t = (y - y0 + 1) / (y1 - y0 + 2)
        arr[y] = top * (1 - t) + bot * t
    out = Image.fromarray(arr.clip(0, 255).astype("uint8"))
    return out.filter(ImageFilter.GaussianBlur(0.0))

def centered(im, dy=105):
    """يُنزل الدماغ إلى مركز الصورة (للأيقونة المتكيّفة)، ويملأ الأعلى بتكرار الحافة."""
    out = Image.new("RGB", im.size)
    out.paste(im, (0, dy))
    top = im.crop((0, 0, im.width, 1)).resize((im.width, dy))
    out.paste(top.filter(ImageFilter.GaussianBlur(6)), (0, 0))
    return out

def rounded(im, size, radius=0.5):
    im = im.resize((size, size), Image.LANCZOS).convert("RGBA")
    m = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), radius=int(size * 4 * radius), fill=255)
    im.putalpha(m.resize((size, size), Image.LANCZOS))
    return im

def main():
    base = clean()
    # شارة داخل التطبيق: الدماغ فقط
    badge = base.crop((152, 40, 862, 750))
    rounded(badge, 256).save(os.path.join(ROOT, "www", "logo.png"), optimize=True)
    if len(sys.argv) < 2:
        return
    res = sys.argv[1]
    fg = centered(base)
    dens = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for d, px in dens.items():
        folder = os.path.join(res, "mipmap-" + d)
        os.makedirs(folder, exist_ok=True)
        legacy = fg.crop((92, 92, 932, 932))
        rounded(legacy, px, 0.18).save(os.path.join(folder, "ic_launcher.png"))
        rounded(legacy, px, 0.5).save(os.path.join(folder, "ic_launcher_round.png"))
        fg.resize((px * 9 // 4, px * 9 // 4), Image.LANCZOS).save(os.path.join(folder, "ic_launcher_foreground.png"))
    vals = os.path.join(res, "values"); os.makedirs(vals, exist_ok=True)
    with open(os.path.join(vals, "ic_launcher_background.xml"), "w") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0A1738</color>\n</resources>\n')
    # شاشة البداية: نغيّر كل splash.png موجود بنفس أبعاده
    for root, _, files in os.walk(res):
        for n in files:
            if n == "splash.png":
                p = os.path.join(root, n); w, h = Image.open(p).size
                canvas = Image.new("RGB", (w, h), NAVY)
                bg = base.resize((max(w, h), max(w, h)), Image.LANCZOS)
                canvas.paste(bg, ((w - bg.width) // 2, (h - bg.height) // 2))
                canvas.save(p)

if __name__ == "__main__":
    main()
