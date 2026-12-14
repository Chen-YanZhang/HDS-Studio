"""Generate multi-resolution PNG-in-ICO oscilloscope icon (zero external deps)."""
from __future__ import annotations

import math
import pathlib
import struct
import zlib

WAVE_POINTS = (
    (3.0 / 32.0, 16.0 / 32.0),
    (8.0 / 32.0, 16.0 / 32.0),
    (11.0 / 32.0, 7.0 / 32.0),
    (16.0 / 32.0, 25.0 / 32.0),
    (20.0 / 32.0, 12.0 / 32.0),
    (23.0 / 32.0, 16.0 / 32.0),
    (29.0 / 32.0, 16.0 / 32.0),
)


def _clamp01(x: float) -> float:
    return 0.0 if x <= 0.0 else (1.0 if x >= 1.0 else x)


def _blend(bg: tuple[float, float, float], fg: tuple[float, float, float], alpha: float) -> tuple[float, float, float]:
    inv = 1.0 - alpha
    return (bg[0] * inv + fg[0] * alpha, bg[1] * inv + fg[1] * alpha, bg[2] * inv + fg[2] * alpha)


def _rounded_rect_sdf(px: float, py: float, half_w: float, half_h: float, radius: float) -> float:
    qx = abs(px) - (half_w - radius)
    qy = abs(py) - (half_h - radius)
    ox = max(qx, 0.0)
    oy = max(qy, 0.0)
    return math.hypot(ox, oy) + min(max(qx, qy), 0.0) - radius


def _dist_seg(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    denom = dx * dx + dy * dy
    if denom <= 0.0:
        return math.hypot(px - ax, py - ay)
    t = _clamp01(((px - ax) * dx + (py - ay) * dy) / denom)
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def render_png(size: int) -> bytes:
    """Render an anti-aliased RGBA PNG icon of `size` x `size`."""
    bg_col = (11.0, 18.0, 32.0)       # #0b1220
    border_col = (30.0, 41.0, 59.0)   # #1e293b
    grid_col = (30.0, 41.0, 59.0)     # #1e293b
    wave_col = (250.0, 204.0, 21.0)   # #facc15

    cx = (size - 1) * 0.5
    pad = max(0.5, size * 0.03)
    half_box = size * 0.5 - pad
    radius = max(2.0, size * 0.1875)
    border_w = max(0.8, size / 32.0)

    pts = [(x * size, y * size) for x, y in WAVE_POINTS]
    segs = list(zip(pts[:-1], pts[1:]))
    trace_r = max(0.75, size * 1.35 / 32.0)
    glow_r = trace_r + max(1.2, size * 1.6 / 32.0)

    grid_lines = [size * 0.25, size * 0.5, size * 0.75]
    grid_hw = max(0.45, size * 0.35 / 32.0)

    rows = bytearray()
    for y in range(size):
        rows.append(0)  # PNG filter type 0 (None)
        dy = y - cx
        py = y + 0.5
        for x in range(size):
            dx = x - cx
            px = x + 0.5
            sd = _rounded_rect_sdf(dx, dy, half_box, half_box, radius)
            cov = _clamp01(0.5 - sd)
            if cov <= 0.0:
                rows.extend((0, 0, 0, 0))
                continue

            rgb = bg_col
            # Subtle inner oscilloscope grid & crosshairs
            grid_dist = min(
                min(abs(px - g) for g in grid_lines),
                min(abs(py - g) for g in grid_lines),
            )
            if grid_dist < grid_hw + 0.6:
                g_alpha = 0.55 * _clamp01(grid_hw + 0.5 - grid_dist)
                rgb = _blend(rgb, grid_col, g_alpha)

            # Soft outer border inside rounded box
            if sd > -border_w - 0.6:
                b_alpha = 0.9 * _clamp01(border_w + 0.5 + sd)
                rgb = _blend(rgb, border_col, b_alpha)

            # Golden waveform polyline with gentle glow + crisp AA stroke
            dmin = min(_dist_seg(px, py, ax, ay, bx, by) for (ax, ay), (bx, by) in segs)
            if dmin < glow_r:
                glow = 0.22 * _clamp01(1.0 - (dmin - trace_r) / max(glow_r - trace_r, 1e-6))
                if dmin <= trace_r + 0.6:
                    stroke = _clamp01(trace_r + 0.5 - dmin)
                    alpha = max(stroke, glow)
                else:
                    alpha = glow
                rgb = _blend(rgb, wave_col, alpha)

            r_u = max(0, min(255, int(round(rgb[0]))))
            g_u = max(0, min(255, int(round(rgb[1]))))
            b_u = max(0, min(255, int(round(rgb[2]))))
            a_u = max(0, min(255, int(round(cov * 255.0))))
            rows.extend((r_u, g_u, b_u, a_u))

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(rows), 9)
    return b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def build_ico(out_path: pathlib.Path, sizes: tuple[int, ...] = (16, 32, 48, 256)) -> pathlib.Path:
    """Write a Windows multi-resolution PNG-in-ICO file."""
    images = [(s, render_png(s)) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries = bytearray()
    payload = bytearray()
    for s, png in images:
        dim = 0 if s >= 256 else s
        entries.extend(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png), offset))
        payload.extend(png)
        offset += len(png)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(header + bytes(entries) + bytes(payload))
    return out_path


def main() -> None:
    root = pathlib.Path(__file__).resolve().parents[1]
    out = build_ico(root / "hdsstudio" / "web" / "icon.ico")
    print(f"Generated {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
