#!/usr/bin/env python3
"""Draw social cards for model, home, docs and privacy pages.

The model page is one card for every model, so it carries no model name: the
heading, rule and labels are fixed and the motif is the site's, drawn in the
same language as the other cards (fixed seed, Bayer dither, scanlines, grain).
House palette comes from public/index.html's dark theme tokens.

Fonts are the site's web fonts as TTF, downloaded once, e.g.:

    curl -s -A "Mozilla/5.0" -o /tmp/gf.css \
      "https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@800&family=JetBrains+Mono:wght@400;600"
    curl -sL -o /tmp/bsd800.ttf  "$(grep -o 'https://[^)]*bigshoulders[^)]*' /tmp/gf.css | head -1)"
    curl -sL -o /tmp/jbm400.ttf "$(grep -o 'https://[^)]*jetbrains[^)]*' /tmp/gf.css | head -1)"

Then: python3 tools/og-cards.py --font-dir /tmp
"""

import argparse
import math
import random
from PIL import Image, ImageDraw, ImageFont

# Dark theme tokens from public/index.html.
PAPER = (10, 9, 8)        # --paper
CARD = (18, 16, 12)       # --card
CREAM = (243, 234, 210)    # --fg
MUTED = (185, 173, 143)    # --muted
GOLD = (230, 193, 90)      # --gold
GOLD_DEEP = (138, 106, 34) # --gold-deep

W, H = 1200, 630
# 4x4 Bayer matrix: ordered dithering keeps the swarm's texture reproducible.
BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]


def bayer_threshold(x, y):
    return (BAYER[y % 4][x % 4] + 0.5) / 16.0


def mix(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def peer(draw, x, y, r, intensity, seed_x, seed_y):
    """One dithered swarm peer: a gold dot whose two shades are Bayer-mixed."""
    shade = mix(GOLD_DEEP, GOLD, max(0.0, min(1.0, intensity)))
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            if dx * dx + dy * dy > r * r:
                continue
            px, py = x + dx, y + dy
            dith = mix(GOLD_DEEP, shade, 0.35 + 0.5 * bayer_threshold(px + seed_x, py + seed_y))
            draw.point((px, py), dith)


def swarm_in_glass(draw, cx, cy, radius):
    """A dense swarm inside the magnifier, thinning towards the rim."""
    rng = random.Random(4711)
    for _ in range(560):
        angle = rng.uniform(0, 2 * math.pi)
        # Square-root sampling keeps the density even across the disc.
        dist = radius * math.sqrt(rng.uniform(0, 1)) * 0.92
        x = round(cx + dist * math.cos(angle))
        y = round(cy + dist * math.sin(angle))
        falloff = 1.0 - dist / radius
        intensity = 0.45 + 0.55 * falloff * rng.uniform(0.5, 1.0)
        peer(draw, x, y, rng.choice((2, 2, 3, 3)), intensity, rng.randrange(64), rng.randrange(64))


def strays(draw):
    """A few dim peers drifting outside the glass, like the home card's sky."""
    rng = random.Random(23)
    for x, y, r, i in [
        (700, 90, 2, 0.30), (770, 150, 2, 0.22), (1130, 120, 2, 0.26),
        (1090, 60, 2, 0.20), (730, 520, 2, 0.24), (1140, 470, 2, 0.28),
        (820, 570, 2, 0.18), (1050, 540, 3, 0.22),
    ]:
        peer(draw, x, y, r, i, rng.randrange(64), rng.randrange(64))


def magnifier(draw, cx, cy, radius):
    """The glass: a rim, a darker field, the dense swarm, and a handle."""
    draw.ellipse([cx - radius - 18, cy - radius - 18, cx + radius + 18, cy + radius + 18],
                 fill=GOLD)
    draw.ellipse([cx - radius - 12, cy - radius - 12, cx + radius + 12, cy + radius + 12],
                 fill=GOLD_DEEP)
    draw.ellipse([cx - radius - 3, cy - radius - 3, cx + radius + 3, cy + radius + 3], fill=CARD)
    draw.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=CARD)
    swarm_in_glass(draw, cx, cy, radius)
    # Handle: a gold-deep bar at 45 degrees from the rim's lower left.
    hx, hy = cx - radius - 22, cy + radius + 22
    ex, ey = hx - 120, hy + 120
    steps = int(math.hypot(ex - hx, ey - hy))
    for i in range(steps):
        t = i / steps
        draw.line([(hx * (1 - t) + ex * t, hy * (1 - t) + ey * t),
                   (hx * (1 - t) + ex * t + 1, hy * (1 - t) + ey * t + 1)], fill=GOLD_DEEP, width=18)
    draw.ellipse([hx - 9, hy - 9, hx + 9, hy + 9], fill=GOLD)


def text(draw, xy, value, font, fill):
    draw.text(xy, value, font=font, fill=fill)


COPY = {
    "model": ("Model torrents", "Quantisations, revisions and sizes.",
              "Live seeder counts, magnets and watch", "controls, from every torrent site."),
    "home": ("Swarm Finder", "Find open-weight AI model torrents.",
             "Compare seeders across sites and", "pick a download that’s still active."),
    "docs": ("API & data", "Search the catalogue from your code.",
             "Explore feeds, daily dumps and", "command-line examples."),
    "privacy": ("Privacy", "What Swarm Finder counts,",
                "what stays in your browser and", "how to clear your local data.")
}


def motif(draw, page):
    if page == "model":
        magnifier(draw, 905, 285, 165)
        return
    x, y = 935, 308
    if page == "home":
        for r in (115, 164, 204):
            draw.ellipse((x-r,y-r,x+r,y+r), outline=GOLD_DEEP, width=2)
        swarm_in_glass(draw, x, y, 218)
        for dx, dy in [(0,-164),(-164,0),(92,69),(164,0),(-92,69),(0,164)]:
            draw.line((x,y,x+dx,y+dy), fill=GOLD, width=3)
            draw.ellipse((x+dx-10,y+dy-10,x+dx+10,y+dy+10), fill=GOLD)
        draw.ellipse((x-24,y-24,x+24,y+24), fill=CREAM)
    elif page == "docs":
        swarm_in_glass(draw, x, y, 215)
        for sign in (-1, 1):
            draw.line([(x+sign*85,y-88),(x+sign*178,y),(x+sign*85,y+88)],
                      fill=GOLD, width=20, joint="curve")
        draw.line((x+38,y-138,x-38,y+138), fill=CREAM, width=18)
    else:
        draw.arc((x-90,y-175,x+90,y+14), 180, 360, fill=GOLD, width=18)
        for dx in (-81,81):
            draw.line((x+dx,y-82,x+dx,y-20),fill=GOLD,width=18)
        draw.rounded_rectangle((x-148,y-40,x+148,y+163),radius=24,outline=GOLD,width=10)
        swarm_in_glass(draw, x, y+60, 98)
        draw.ellipse((x-23,y+20,x+23,y+66),fill=CREAM)
        draw.line((x,y+52,x,y+105),fill=CREAM,width=14)


def card(font_dir, page="model"):
    im = Image.new("RGB", (W, H), PAPER)
    draw = ImageDraw.Draw(im)
    fonts = lambda name, size: ImageFont.truetype(f"{font_dir}/{name}", size)
    eyebrow = fonts("jbm400.ttf", 26)
    heading = fonts("bsd800.ttf", 128)
    body = fonts("jbm400.ttf", 27)
    foot = fonts("jbm400.ttf", 24)

    text(draw, (60, 64), "SWARM FINDER  ·  ONE MODEL, ONE SWARM", eyebrow, MUTED)
    title, *lines = COPY[page]
    text(draw, (54, 108), title, heading, CREAM)
    draw.rectangle([60, 292, 420, 296], fill=GOLD)
    for i, line in enumerate(lines):
        text(draw, (60, 330 + i*42), line, body, MUTED)
    text(draw, (60, 556), "swarm.qcai.uk", foot, GOLD)
    motif(draw, page)
    strays(draw)

    # Scanlines: every third row is pressed down a little, like a CRT.
    dark = Image.new("RGB", (W, H), (0, 0, 0))
    ImageDraw.Draw(dark).rectangle([0, 0, W, H], fill=(6, 6, 6))
    for y in range(0, H, 3):
        im.paste(Image.composite(dark.crop((0, y, W, y + 1)), im.crop((0, y, W, y + 1)),
                                 Image.new("L", (W, 1), 90)), (0, y))
    # Grain: seeded Gaussian noise, held to a whisper so text stays crisp.
    noise = Image.effect_noise((W, H), 12).convert("L").point(lambda v: 30 if v > 150 else 0)
    im = Image.composite(Image.new("RGB", (W, H), (255, 250, 235)), im, noise)
    return im


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--font-dir", default="/tmp", help="directory holding bsd800.ttf and jbm400.ttf")
    ap.add_argument("--page", choices=COPY, default="model")
    ap.add_argument("--out")
    args = ap.parse_args()
    args.out = args.out or f"public/og-{args.page}-1200x630.png"
    card(args.font_dir, args.page).save(args.out, optimize=True)
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
