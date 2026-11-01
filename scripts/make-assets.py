#!/usr/bin/env python3
"""يولّد أيقونات أندرويد وشاشة البداية من assets/mark.png (الأيقونة المتجهية بخلفية شفافة).
الاستعمال: make-assets.py <مجلد res لأندرويد>"""
import os, sys
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
MARK = Image.open(os.path.join(ROOT, "assets", "mark.png")).convert("RGBA")
TOP, BOT = (9, 20, 52), (27, 18, 68)          # كحلي إلى بنفسجي غامق (ألوان الشعار)


def background(size):
    """تدرّج قطري + توهّج ناعم خلف الأيقونة."""
    base = Image.new("RGB", (size, size))
    px = base.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * size - 2)
            px[x, y] = tuple(int(TOP[i] * (1 - t) + BOT[i] * t) for i in range(3))
    glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse((size * .2, size * .22, size * .8, size * .78), fill=(90, 130, 255, 70))
    base = Image.alpha_composite(base.convert("RGBA"), glow.filter(ImageFilter.GaussianBlur(size * .08)))
    return base


def composed(size, mark_frac):
    """الأيقونة كاملة (خلفية + علامة) بحجم size، والعلامة بنسبة mark_frac من العرض."""
    base = background(size)
    m = int(size * mark_frac)
    mk = MARK.resize((m, m), Image.LANCZOS)
    base.alpha_composite(mk, ((size - m) // 2, (size - m) // 2))
    return base


def rounded(im, size, radius):
    im = im.resize((size, size), Image.LANCZOS).convert("RGBA")
    mask = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), radius=int(size * 4 * radius), fill=255)
    im.putalpha(mask.resize((size, size), Image.LANCZOS))
    return im


def main():
    res = sys.argv[1]
    legacy = composed(432, 0.80)             # أيقونة قديمة: العلامة أكبر
    adaptive = composed(432, 0.58)           # متكيّفة: العلامة داخل المنطقة الآمنة (66٪ من 108dp)
    for d, px in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
        folder = os.path.join(res, "mipmap-" + d)
        os.makedirs(folder, exist_ok=True)
        rounded(legacy, px, 0.2).save(os.path.join(folder, "ic_launcher.png"))
        rounded(legacy, px, 0.5).save(os.path.join(folder, "ic_launcher_round.png"))
        adaptive.resize((px * 9 // 4, px * 9 // 4), Image.LANCZOS).convert("RGB").save(os.path.join(folder, "ic_launcher_foreground.png"))
    vals = os.path.join(res, "values"); os.makedirs(vals, exist_ok=True)
    with open(os.path.join(vals, "ic_launcher_background.xml"), "w") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0A1434</color>\n</resources>\n')
    for root, _, files in os.walk(res):          # شاشة البداية: نفس الخلفية والعلامة في المنتصف
        for n in files:
            if n == "splash.png":
                p = os.path.join(root, n); w, h = Image.open(p).size
                big = max(w, h)
                canvas = background(big).crop(((big - w) // 2, (big - h) // 2, (big - w) // 2 + w, (big - h) // 2 + h))
                m = int(min(w, h) * 0.5)
                canvas.alpha_composite(MARK.resize((m, m), Image.LANCZOS), ((w - m) // 2, (h - m) // 2))
                canvas.convert("RGB").save(p)


if __name__ == "__main__":
    main()
