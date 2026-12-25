#!/usr/bin/env python3
"""Generate an original radar-motif launcher icon (PNG, several densities).

Drawn from scratch with PIL: dark navy rounded square, teal concentric
radar rings, a sweep wedge and a couple of blips. No third-party assets.
"""
import math
import os

from PIL import Image, ImageDraw

BASE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "res")
DENSITIES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
SS = 4  # supersampling factor for smooth edges


def draw_icon(size):
    s = size * SS
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img, "RGBA")
    # Background rounded square
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22),
                        fill=(10, 14, 26, 255))
    cx = cy = s / 2
    max_r = s * 0.38
    teal = (45, 212, 191)
    # Sweep wedge (translucent, pointing up-right)
    d.pieslice([cx - max_r, cy - max_r, cx + max_r, cy + max_r],
               start=-95, end=-25, fill=teal + (70,))
    # Concentric rings
    for frac, alpha in ((1.0, 255), (0.68, 200), (0.38, 160)):
        r = max_r * frac
        w = max(2, int(s * 0.018))
        d.ellipse([cx - r, cy - r, cx + r, cy + r],
                  outline=teal + (alpha,), width=w)
    # Cross hairs
    w = max(2, int(s * 0.012))
    d.line([cx - max_r, cy, cx + max_r, cy], fill=teal + (110,), width=w)
    d.line([cx, cy - max_r, cx, cy + max_r], fill=teal + (110,), width=w)
    # Sweep leading edge
    ang = math.radians(-25)
    d.line([cx, cy, cx + max_r * math.cos(ang), cy + max_r * math.sin(ang)],
           fill=teal + (255,), width=max(2, int(s * 0.02)))
    # Blips
    for ang_deg, frac, rad_frac, color in (
            (-55, 0.62, 0.055, (250, 204, 21, 255)),
            (140, 0.8, 0.045, teal + (255,)),
            (60, 0.45, 0.04, teal + (220,))):
        a = math.radians(ang_deg)
        bx = cx + max_r * frac * math.cos(a)
        by = cy + max_r * frac * math.sin(a)
        br = s * rad_frac
        d.ellipse([bx - br, by - br, bx + br, by + br], fill=color)
    # Center dot
    cr = s * 0.045
    d.ellipse([cx - cr, cy - cr, cx + cr, cy + cr], fill=(255, 255, 255, 255))
    return img.resize((size, size), Image.LANCZOS)


def main():
    for density, size in DENSITIES.items():
        out_dir = os.path.join(BASE, "drawable-" + density)
        os.makedirs(out_dir, exist_ok=True)
        path = os.path.join(out_dir, "icon.png")
        draw_icon(size).save(path)
        print("wrote", path, size)


if __name__ == "__main__":
    main()
