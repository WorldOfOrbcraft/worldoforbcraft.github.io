#!/usr/bin/env python3
"""Check assets/surface against the pinned sources.  Exit status 1 on any failure.

Usage:  python tools/surface/verify.py

Checks: manifest and SHA256SUMS agree with the files; every tile exists with the
right size; JPEG fidelity (PSNR) of each output against a fresh Lanczos resample of
the original; the georeferencing of the original GeoTIFFs (read from their headers);
landmark positions in the day map; continuity across the +-180 seam; and that day,
night and cloud layers share one grid (edge cross-correlation peaks at zero shift).
"""
import hashlib
import json
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / ".local" / "surface" / "src"
OUT = ROOT / "assets" / "surface"
SPEC = {s["id"]: s for s in json.loads((Path(__file__).parent / "sources.json").read_text(encoding="utf-8"))["sources"]}
failures = []


def check(ok, msg):
    print(("PASS " if ok else "FAIL ") + msg)
    if not ok:
        failures.append(msg)


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def psnr(a, b):
    mse = np.mean((a.astype(np.float64) - b.astype(np.float64)) ** 2)
    return 99.0 if mse == 0 else 10 * np.log10(255.0 ** 2 / mse)


def geotiff_head(path):
    d = Path(path).read_bytes()
    bo = "<" if d[:2] == b"II" else ">"
    off = struct.unpack(bo + "I", d[4:8])[0]
    n = struct.unpack(bo + "H", d[off:off + 2])[0]
    tags = {}
    for i in range(n):
        e = d[off + 2 + i * 12: off + 14 + i * 12]
        tag, typ, cnt = struct.unpack(bo + "HHI", e[:8])
        if typ == 3 and cnt == 1:
            tags[tag] = struct.unpack(bo + "H", e[8:10])[0]
        elif typ == 4 and cnt == 1:
            tags[tag] = struct.unpack(bo + "I", e[8:12])[0]
        elif typ == 12:
            o = struct.unpack(bo + "I", e[8:12])[0]
            tags[tag] = struct.unpack(bo + "%dd" % cnt, d[o:o + 8 * cnt])
        elif typ == 3 and tag == 34735:
            o = struct.unpack(bo + "I", e[8:12])[0]
            tags[tag] = struct.unpack(bo + "%dH" % cnt, d[o:o + 2 * cnt])
    return tags


def land_mask(rgb):
    """Day map: water is blue-dominant, land is not."""
    r, g, b = (rgb[..., i].astype(int) for i in range(3))
    return ~((b > r + 12) & (b >= g))


def lon_to_x(lon, w):
    return (lon + 180.0) / 360.0 * w


def lat_to_y(lat, h):
    return (90.0 - lat) / 180.0 * h


def gradient(img):
    g = np.asarray(img.convert("L"), dtype=np.float32)
    gy, gx = np.gradient(g)
    return np.hypot(gx, gy)


def best_shift(a, b, r=6):
    a = (a - a.mean()) / a.std()
    best = None
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            bb = np.roll(np.roll(b, dy, 0), dx, 1)
            c = float(np.mean(a * (bb - bb.mean()) / bb.std()))
            if best is None or c > best[0]:
                best = (c, dx, dy)
    return best


def main():
    manifest = json.loads((OUT / "manifest.json").read_text(encoding="utf-8"))
    W, H, cols, rows, ts = (manifest[k] for k in ("width", "height", "columns", "rows", "tileSize"))

    # ---- files, hashes, sizes
    sums = {}
    for line in (OUT / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        digest, name = line.split("  ", 1)
        sums[name] = digest
    bad = [n for n, d in sums.items() if sha256_of(OUT / n) != d]
    check(not bad, "SHA256SUMS matches %d files" % len(sums))
    files = [p for p in OUT.rglob("*") if p.is_file()]
    total = sum(p.stat().st_size for p in files)
    check(total <= 100e6, "total size %.1f MB <= 100 MB" % (total / 1e6))
    check(all(p.stat().st_size < 20e6 for p in files), "every file < 20 MB (largest %.2f MB)" % (max(p.stat().st_size for p in files) / 1e6))
    check(set(sums) >= {p.relative_to(OUT).as_posix() for p in files if p.name != "SHA256SUMS"}, "SHA256SUMS lists every file")

    # ---- source pins
    for sid in ("day", "night", "clouds"):
        s = SPEC[sid]
        check(sha256_of(SRC / s["file"]) == s["sha256"], "source %s hash pinned" % sid)

    # ---- sizes
    expect = {"day-1024.jpg": ((1024, 512), "RGB"), "day-4096.jpg": ((4096, 2048), "RGB"), "day-8192.jpg": ((8192, 4096), "RGB"),
              "night.jpg": ((4096, 2048), "RGB"), "clouds.jpg": ((2048, 1024), "L")}
    for name, (size, mode) in expect.items():
        with Image.open(OUT / name) as im:
            check(im.size == size and im.mode == mode, "%s is %dx%d %s" % (name, im.size[0], im.size[1], im.mode))
    check(W == cols * ts and H == rows * ts, "tile grid %dx%d x %dpx covers %dx%d exactly" % (cols, rows, ts, W, H))
    missing = [(c, r) for c in range(cols) for r in range(rows) if not (OUT / "tiles" / ("%d-%d.jpg" % (c, r))).exists()]
    check(not missing and len(list((OUT / "tiles").glob("*.jpg"))) == cols * rows, "%d tiles present, none extra" % (cols * rows))

    # ---- georeferencing of the original GeoTIFFs (headers only)
    for sid in ("day", "night"):
        t = geotiff_head(SRC / SPEC[sid]["geotiffHeadFile"])
        sx, sy, _ = t[33550]
        tie = t[33922]
        w, h = SPEC[sid]["width"], SPEC[sid]["height"]
        ok = (abs(tie[3] + 180) < 1e-6 and abs(tie[4] - 90) < 1e-6 and abs(sx * w - 360) < 1e-4 and abs(sy * h - 180) < 1e-4
              and t[256] == w and t[257] == h)
        geokeys = t.get(34735, ())
        pixel_is_area = any(geokeys[i] == 1025 and geokeys[i + 3] == 1 for i in range(4, len(geokeys) - 3, 4))
        check(ok and pixel_is_area, "%s GeoTIFF: UL (%.4f, %.4f), %.6f deg/px, 360x180 deg, PixelIsArea, EPSG:4326" % (sid, tie[3], tie[4], sx))

    # ---- fidelity against fresh resamples of the original
    day = Image.open(SRC / SPEC["day"]["file"]).convert("RGB")
    for name in ("day-1024.jpg", "day-4096.jpg", "day-8192.jpg"):
        w = int(name[4:-4])
        ref = np.asarray(day.resize((w, w // 2), Image.LANCZOS))
        out = np.asarray(Image.open(OUT / name).convert("RGB"))
        p = psnr(ref, out)
        check(p >= 38, "%s PSNR vs original resample %.1f dB (>= 38)" % (name, p))
    ref = day.resize((W, H), Image.LANCZOS)
    del day
    assembled = Image.new("RGB", (W, H))
    for c in range(cols):
        for r in range(rows):
            with Image.open(OUT / "tiles" / ("%d-%d.jpg" % (c, r))) as t:
                assert t.size == (ts, ts), (c, r, t.size)
                assembled.paste(t, (c * ts, r * ts))
    p = psnr(np.asarray(ref), np.asarray(assembled))
    check(p >= 38, "tiles %dx%d reassembled PSNR vs original resample %.1f dB (>= 38)" % (W, H, p))
    # worst single tile, to catch a bad tile rather than an average
    ra, aa = np.asarray(ref), np.asarray(assembled)
    worst = min(psnr(ra[r * ts:(r + 1) * ts, c * ts:(c + 1) * ts], aa[r * ts:(r + 1) * ts, c * ts:(c + 1) * ts]) for c in range(cols) for r in range(rows))
    check(worst >= 33, "worst single tile PSNR %.1f dB (>= 33)" % worst)
    # the 8192 file is exactly 2x2 tiles per tile-pair only if tile grid is the power-of-two one
    del ref, ra, aa, assembled

    night_ref = np.asarray(Image.open(SRC / SPEC["night"]["file"]).convert("RGB").resize((4096, 2048), Image.LANCZOS))
    p = psnr(night_ref, np.asarray(Image.open(OUT / "night.jpg").convert("RGB")))
    check(p >= 40, "night.jpg PSNR vs original resample %.1f dB (>= 40)" % p)
    cl_ref = np.asarray(Image.open(SRC / SPEC["clouds"]["file"]).convert("L"))
    cl = np.asarray(Image.open(OUT / "clouds.jpg"))
    p = psnr(cl_ref, cl)
    check(p >= 40, "clouds.jpg PSNR vs NASA original %.1f dB (>= 40)" % p)
    check(cl.min() <= 5 and cl.max() >= 250 and 40 < cl.mean() < 130, "clouds.jpg is a white-on-black mask (min %d max %d mean %.0f)" % (cl.min(), cl.max(), cl.mean()))

    # ---- landmarks in the 8192 day map (positions published by every gazetteer)
    d8 = np.asarray(Image.open(OUT / "day-8192.jpg").convert("RGB"))
    h8, w8 = d8.shape[:2]
    land = land_mask(d8)
    # Cape Agulhas, southernmost point of Africa: 34.83 S, 20.00 E
    x = int(lon_to_x(20.0, w8))
    ys = range(int(lat_to_y(-33.0, h8)), int(lat_to_y(-37.0, h8)))
    last = max(y for y in ys if land[y, x - 4:x + 5].any())
    lat = 90 - (last + 0.5) / h8 * 180
    check(abs(lat - (-34.83)) < 0.15, "Cape Agulhas southernmost land %.2f S (true 34.83 S)" % -lat)
    # Cap-Vert / Pointe des Almadies, westernmost point of Africa: 17.53 W, 14.74 N
    y = int(lat_to_y(14.74, h8))
    xs = range(int(lon_to_x(-21, w8)), int(lon_to_x(-14, w8)))
    first = min(x for x in xs if land[y - 3:y + 4, x].any())
    lon = (first + 0.5) / w8 * 360 - 180
    check(abs(lon - (-17.53)) < 0.2, "Cap-Vert westernmost land %.2f E (true -17.53)" % lon)
    # Ras Hafun, easternmost point of mainland Africa: 51.41 E, 10.43 N
    y = int(lat_to_y(10.43, h8))
    first = max(x for x in range(int(lon_to_x(48, w8)), int(lon_to_x(55, w8))) if land[y - 3:y + 4, x].any())
    lon = (first + 0.5) / w8 * 360 - 180
    check(abs(lon - 51.41) < 0.2, "Ras Hafun easternmost land %.2f E (true 51.41)" % lon)
    # Greenwich: the prime meridian passes through Greenland-Iceland-UK-Africa; check Gulf of Guinea coast at 0 deg
    # (Ghana/Togo coast near 5.6 N)
    x = int(lon_to_x(0.0, w8))
    ys = range(int(lat_to_y(8, h8)), int(lat_to_y(3, h8)))
    coast = min(y for y in ys if not land[y, x - 3:x + 4].any())
    lat = 90 - (coast + 0.5) / h8 * 180
    check(abs(lat - 5.6) < 0.35, "Gulf of Guinea coast on the prime meridian %.2f N (true 5.6 N)" % lat)

    # ---- +-180 seam continuity (compare wrap column difference with ordinary neighbours)
    for name in ("day-8192.jpg", "night.jpg"):
        a = np.asarray(Image.open(OUT / name).convert("RGB")).astype(np.float32)
        seam = np.abs(a[:, 0] - a[:, -1]).mean()
        inner = np.mean([np.abs(a[:, i] - a[:, i + 1]).mean() for i in range(a.shape[1] // 2, a.shape[1] // 2 + 50)])
        check(seam < 3 * inner + 1, "%s wraps at +-180: seam diff %.2f vs interior neighbour diff %.2f" % (name, seam, inner))

    # ---- one grid for every layer
    day2048 = Image.open(OUT / "day-4096.jpg").convert("RGB").resize((2048, 1024), Image.LANCZOS)
    gd = gradient(day2048)
    land2002 = Image.open(SRC / SPEC["check-land"]["file"]).convert("RGB")
    c, dx, dy = best_shift(gd, gradient(land2002))
    check((dx, dy) == (0, 0) and c > 0.2, "day vs NASA 2002 land/ocean/ice edge correlation %.2f peaks at shift (%d,%d) px" % (c, dx, dy))
    night = Image.open(OUT / "night.jpg").convert("RGB").resize((2048, 1024), Image.LANCZOS)
    ln = np.sqrt(np.asarray(night.convert("L"), dtype=np.float32))
    gy, gx = np.gradient(ln)
    c, dx, dy = best_shift(gd, np.hypot(gx, gy))
    check((dx, dy) == (0, 0) and c > 0.1, "day vs night edge correlation %.2f peaks at shift (%d,%d) px" % (c, dx, dy))
    cloud_scene = np.asarray(Image.open(SRC / SPEC["check-land-cloud"]["file"]).convert("L"), dtype=np.float32)
    clean = np.asarray(Image.open(SRC / SPEC["check-land"]["file"]).convert("L"), dtype=np.float32)
    cloud_ref = np.clip(cloud_scene - clean, 0, None)  # what clouds added to the NASA scene
    c, dx, dy = best_shift(cloud_ref - cloud_ref.mean(), cl.astype(np.float32), r=4)  # peak location is the test; magnitude is limited by JPEG noise and shading in the difference image
    check((dx, dy) == (0, 0) and c > 0.3, "clouds.jpg vs clouds in NASA's 2002 composite correlation %.2f peaks at shift (%d,%d) px" % (c, dx, dy))

    print("\n%d check(s) failed" % len(failures) if failures else "\nall checks passed")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
