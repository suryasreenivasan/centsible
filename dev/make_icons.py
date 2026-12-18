"""Draw the app icons (same design as icons/favicon.svg) with Pillow.

    python dev/make_icons.py
"""
import math
import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BG, ARC, GREEN = (23, 26, 36, 255), (233, 235, 242, 255), (74, 222, 128, 255)


def draw(size, rounded=True, content=1.0):
    """Design space is 64 units; `content` < 1 shrinks the drawing (maskable safe zone)."""
    ss = 4  # supersample, then scale down for smooth edges
    S = size * ss
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    u = S / 64
    if rounded:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=14 * u, fill=BG)
    else:
        d.rectangle([0, 0, S, S], fill=BG)

    cy0 = 33.75  # vertical centre of the drawing in design units

    def P(x, y):  # design units -> pixels, scaled around the drawing's centre
        return ((32 + (x - 32) * content) * u, (32 + (y - cy0) * content) * u)

    def arc(r, a0, a1, width, color):
        # angles in degrees from straight up, clockwise; draw as many short round-capped segments
        steps = 60
        pts = []
        for i in range(steps + 1):
            a = math.radians(a0 + (a1 - a0) * i / steps)
            pts.append(P(32 + r * math.sin(a), 46 - r * math.cos(a)))
        w = width * u * content
        d.line(pts, fill=color, width=int(round(w)), joint="curve")
        for x, y in (pts[0], pts[-1]):
            d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill=color)

    arc(22, -60, 60, 5, ARC)
    arc(22, -10, 10, 5, GREEN)
    (x0, y0), (x1, y1) = P(32, 46), P(32, 18)
    w = 4 * u * content
    d.line([(x0, y0), (x1, y1)], fill=GREEN, width=int(round(w)))
    d.ellipse([x1 - w / 2, y1 - w / 2, x1 + w / 2, y1 + w / 2], fill=GREEN)
    r = 5 * u * content
    d.ellipse([x0 - r, y0 - r, x0 + r, y0 + r], fill=GREEN)
    return img.resize((size, size), Image.LANCZOS)


def main():
    out = os.path.join(ROOT, "icons")
    draw(192).save(os.path.join(out, "icon-192.png"))
    draw(512).save(os.path.join(out, "icon-512.png"))
    draw(512, rounded=False, content=0.78).save(os.path.join(out, "maskable-512.png"))
    draw(180, rounded=False, content=0.86).save(os.path.join(out, "apple-touch-icon.png"))
    print("icons written to", out)


if __name__ == "__main__":
    main()
