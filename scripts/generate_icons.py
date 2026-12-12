"""Build true-alpha transparent PNG logos and Chrome/Firefox icons from the studio master emblem."""

from __future__ import annotations

from collections import deque
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
MASTER_SRC = ROOT / "assets" / "logo-master.jpg"
EXT_DIR = ROOT / "extension"
DOCS_ASSETS = ROOT / "docs" / "assets"

ICON_SIZES = (16, 32, 48, 128)


def remove_white_matte_clean(img: Image.Image) -> Image.Image:
    """Cut out the solid-bordered TWiN hexagon crest from pure white with zero halo and zero interior holes."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()

    def is_outer_white(r: int, g: int, b: int) -> bool:
        return r >= 222 and g >= 222 and b >= 222 and (max(r, g, b) - min(r, g, b)) <= 28

    # 1. Edge-connected BFS flood-fill of the outer white canvas.
    #    The continuous dark obsidian & brass outer hexagon frame blocks BFS completely,
    #    protecting 100% of interior starlight flares, compass stars, and bridge highlights.
    outer = bytearray(w * h)
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            idx = y * w + x
            if not outer[idx] and is_outer_white(*px[x, y][:3]):
                outer[idx] = 1
                q.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            idx = y * w + x
            if not outer[idx] and is_outer_white(*px[x, y][:3]):
                outer[idx] = 1
                q.append((x, y))

    while q:
        cx, cy = q.popleft()
        for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                nidx = ny * w + nx
                if not outer[nidx] and is_outer_white(*px[nx, ny][:3]):
                    outer[nidx] = 1
                    q.append((nx, ny))

    # 2. Clear outer background to full transparency.
    for y in range(h):
        row = y * w
        for x in range(w):
            if outer[row + x]:
                px[x, y] = (0, 0, 0, 0)

    # 3. Collect the 3px outer perimeter band bordering `outer` for smooth white-matte defringing.
    rim_dist = bytearray(w * h)  # 0 = interior, 1..3 = distance from outer background
    frontier: list[tuple[int, int]] = []
    for y in range(h):
        row = y * w
        for x in range(w):
            if outer[row + x]:
                continue
            for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if 0 <= nx < w and 0 <= ny < h and outer[ny * w + nx]:
                    rim_dist[row + x] = 1
                    frontier.append((x, y))
                    break

    for step in (2, 3):
        next_frontier: list[tuple[int, int]] = []
        for cx, cy in frontier:
            for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                if 0 <= nx < w and 0 <= ny < h:
                    nidx = ny * w + nx
                    if not outer[nidx] and rim_dist[nidx] == 0:
                        rim_dist[nidx] = step
                        next_frontier.append((nx, ny))
        frontier = next_frontier

    # 4. Un-premultiply ONLY the outer 1-3px anti-aliased rim against white (255,255,255)
    #    so dark backgrounds show crisp obsidian/gold bevel edges with zero white halo.
    for y in range(h):
        row = y * w
        for x in range(w):
            d = rim_dist[row + x]
            if d == 0:
                continue
            r, g, b, _ = px[x, y]
            d_max = max(255 - r, 255 - g, 255 - b)
            luma = (r + g + b) / 3.0
            if d == 1 and luma >= 200:
                px[x, y] = (0, 0, 0, 0)
                continue
            if luma >= 120 and d <= 2:
                alpha_f = min(1.0, max(0.0, (d_max - 18.0) / 140.0))
                if alpha_f <= 0.04:
                    px[x, y] = (0, 0, 0, 0)
                    continue
                inv = 1.0 - alpha_f
                tr = int(min(255, max(0, round((r - inv * 255.0) / alpha_f))))
                tg = int(min(255, max(0, round((g - inv * 255.0) / alpha_f))))
                tb = int(min(255, max(0, round((b - inv * 255.0) / alpha_f))))
                px[x, y] = (tr, tg, tb, int(round(alpha_f * 255)))
            elif d == 3 and luma >= 185:
                # Subtle outer JPEG ringing cleanup without touching solid gold bevels
                alpha_f = min(1.0, max(0.0, (d_max - 10.0) / 120.0))
                inv = 1.0 - alpha_f
                tr = int(min(255, max(0, round((r - inv * 255.0) / max(alpha_f, 0.2)))))
                tg = int(min(255, max(0, round((g - inv * 255.0) / max(alpha_f, 0.2)))))
                tb = int(min(255, max(0, round((b - inv * 255.0) / max(alpha_f, 0.2)))))
                px[x, y] = (tr, tg, tb, int(round(alpha_f * 255)))

    # Tight square crop with ~4% breathing padding so icon fills 16/32/48/128px boldly
    bbox = rgba.getbbox()
    if bbox:
        cropped = rgba.crop(bbox)
        cw, ch = cropped.size
        side = int(round(max(cw, ch) * 1.06))
        canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        canvas.paste(cropped, ((side - cw) // 2, (side - ch) // 2), cropped)
        return canvas
    return rgba


def build_all_icons(master_path: Path | None = None) -> None:
    src = master_path or MASTER_SRC
    if not src.is_file():
        raise FileNotFoundError(f"Missing studio master emblem: {src}")

    raw = Image.open(src)
    clean = remove_white_matte_clean(raw)

    logo_512 = clean.resize((512, 512), Image.Resampling.LANCZOS)
    for dest in (
        ROOT / "assets" / "logo.png",
        EXT_DIR / "assets" / "logo.png",
        DOCS_ASSETS / "logo.png",
    ):
        dest.parent.mkdir(parents=True, exist_ok=True)
        logo_512.save(dest, format="PNG", optimize=True)

    icons_dir = EXT_DIR / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)
    for size in ICON_SIZES:
        resized = clean.resize((size, size), Image.Resampling.LANCZOS)
        if size <= 48:
            r, g, b, a = resized.split()
            rgb = Image.merge("RGB", (r, g, b)).filter(ImageFilter.UnsharpMask(radius=0.6, percent=90, threshold=3))
            r2, g2, b2 = rgb.split()
            resized = Image.merge("RGBA", (r2, g2, b2, a))
        resized.save(icons_dir / f"icon-{size}.png", format="PNG", optimize=True)

    print(f"Generated halo-free transparent 512px logo + {ICON_SIZES} icons from {src}")


if __name__ == "__main__":
    build_all_icons()
