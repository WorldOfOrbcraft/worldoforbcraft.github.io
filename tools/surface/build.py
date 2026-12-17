#!/usr/bin/env python3
"""Build assets/surface from the pinned NASA sources (run fetch.py first).

Usage:  python tools/surface/build.py [--tile-width 16384] [--tile-size 512]

Outputs (all equirectangular, north up, longitude -180..180 west to east,
pixel edges on +-180 and +-90):
  day-1024.jpg day-4096.jpg day-8192.jpg   resampled from the 21600x10800 day map
  tiles/{col}-{row}.jpg                    tile-size px tiles of the day map at
                                           --tile-width (col 0 = west, row 0 = north)
  night.jpg  4096x2048 RGB                 Black Marble 2016
  clouds.jpg 2048x1024 single channel      white cloud on black
  manifest.json, SHA256SUMS

Only Pillow resampling (Lanczos) and JPEG encoding are used; no generated imagery.
Every size is resampled straight from the original, never from another output.
"""
import argparse
import hashlib
import json
import shutil
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import PIL
from PIL import Image

Image.MAX_IMAGE_PIXELS = None  # inputs are hash-pinned NASA files

ROOT = Path(__file__).resolve().parents[2]
SRC_DIR = ROOT / ".local" / "surface" / "src"
OUT = ROOT / "assets" / "surface"
SPEC = json.loads((Path(__file__).parent / "sources.json").read_text(encoding="utf-8"))
SOURCES = {s["id"]: s for s in SPEC["sources"]}

JPEG_DAY = dict(quality=95, optimize=True, progressive=True, subsampling="4:4:4")
JPEG_TILE = dict(quality=93, optimize=True, progressive=False, subsampling="4:4:4")
JPEG_NIGHT = dict(quality=92, optimize=True, progressive=True, subsampling="4:4:4")
JPEG_CLOUD = dict(quality=95, optimize=True, progressive=True)


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load(source_id):
    s = SOURCES[source_id]
    path = SRC_DIR / s["file"]
    if not path.exists():
        sys.exit("missing %s; run tools/surface/fetch.py" % path)
    im = Image.open(path)
    if im.size != (s["width"], s["height"]):
        sys.exit("%s has size %s, expected %dx%d" % (path.name, im.size, s["width"], s["height"]))
    return im.convert("RGB") if source_id != "clouds" else im.convert("L")


def resized(im, width):
    height = width // 2
    assert im.size[0] == 2 * im.size[1] and width == 2 * height
    return im.resize((width, height), Image.LANCZOS)


def file_info(rel):
    p = OUT / rel
    with Image.open(p) as im:
        w, h = im.size
        mode = im.mode
    return {"file": rel, "width": w, "height": h, "mode": mode, "bytes": p.stat().st_size, "sha256": sha256_of(p)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tile-width", type=int, default=16384, help="width of the tiled day map; must be a multiple of tile-size, height is half")
    ap.add_argument("--tile-size", type=int, default=512)
    args = ap.parse_args()
    tw, ts = args.tile_width, args.tile_size
    if tw % ts or (tw // 2) % ts:
        sys.exit("tile-width and tile-width/2 must be multiples of tile-size")
    cols, rows = tw // ts, tw // 2 // ts

    if OUT.exists():
        shutil.rmtree(OUT)
    (OUT / "tiles").mkdir(parents=True)

    day = load("day")
    for w in (1024, 4096, 8192):
        resized(day, w).save(OUT / ("day-%d.jpg" % w), "JPEG", **JPEG_DAY)
        print("day-%d.jpg" % w)

    tiled = resized(day, tw)
    del day

    def write_tile(cr):
        c, r = cr
        tile = tiled.crop((c * ts, r * ts, (c + 1) * ts, (r + 1) * ts))
        tile.save(OUT / "tiles" / ("%d-%d.jpg" % (c, r)), "JPEG", **JPEG_TILE)

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(write_tile, [(c, r) for r in range(rows) for c in range(cols)]))
    del tiled
    print("tiles %dx%d" % (cols, rows))

    night = load("night")
    resized(night, 4096).save(OUT / "night.jpg", "JPEG", **JPEG_NIGHT)
    del night
    # NASA ships the cloud map at 2048x1024 already; keep its native grid.
    load("clouds").save(OUT / "clouds.jpg", "JPEG", **JPEG_CLOUD)
    print("night.jpg clouds.jpg")

    tile_files = sorted((OUT / "tiles").glob("*.jpg"), key=lambda p: tuple(int(x) for x in p.stem.split("-")))
    tile_lines = ["%s  tiles/%s" % (sha256_of(p), p.name) for p in tile_files]
    tile_bytes = sum(p.stat().st_size for p in tile_files)

    def src(sid):
        s = SOURCES[sid]
        return {k: s[k] for k in ("title", "downloadUrl", "pageUrl", "bytes", "sha256", "width", "height", "credit", "dataDate")}

    manifest = {
        "schema": "worldoforbcraft-surface/1",
        "width": tw,
        "height": tw // 2,
        "columns": cols,
        "rows": rows,
        "tileSize": ts,
        "tilePattern": "tiles/{col}-{row}.jpg",
        "tileOrigin": "top-left",
        "tileIndexBase": 0,
        "source": SOURCES["day"]["title"],
        "sourceUrl": SOURCES["day"]["pageUrl"],
        "projection": "equirectangular (plate carree, EPSG:4326 geographic), pixel edges on the extent, north up",
        "extent": {"west": -180, "south": -90, "east": 180, "north": 90, "unit": "degrees"},
        "tiles": {
            "count": len(tile_files),
            "bytes": tile_bytes,
            "format": "jpeg",
            "indexSha256": hashlib.sha256(("\n".join(tile_lines) + "\n").encode()).hexdigest(),
            "hashesFile": "SHA256SUMS",
        },
        "layers": {
            "day": {
                "role": "daylight surface colour with shaded topography and bathymetry",
                "source": src("day"),
                "files": [file_info("day-%d.jpg" % w) for w in (1024, 4096, 8192)],
                "tiledWidth": tw,
            },
            "night": {
                "role": "night-time lights (RGB display image as published by NASA)",
                "source": src("night"),
                "files": [file_info("night.jpg")],
            },
            "clouds": {
                "role": "cloud cover, single channel: white = cloud, black = clear; usable as alpha or mask",
                "source": src("clouds"),
                "files": [file_info("clouds.jpg")],
                "note": "NASA's 2001-era composite, not the same date as the day or night layers; illustrative cloud layer, not a forecast or current weather.",
            },
        },
        "license": SPEC["license"],
        "processing": {
            "script": "tools/surface/build.py",
            "resampling": "Pillow Lanczos, each size resampled directly from the original",
            "jpeg": {"day": JPEG_DAY, "tiles": JPEG_TILE, "night": JPEG_NIGHT, "clouds": JPEG_CLOUD},
            "pillow": PIL.__version__,
            "generativeImagery": False,
            "note": "No data other than NASA's was added; only resampling, tiling and JPEG re-encoding. Byte-identical output requires the same Pillow/libjpeg build.",
        },
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    sums = []
    for rel in ["day-1024.jpg", "day-4096.jpg", "day-8192.jpg", "night.jpg", "clouds.jpg", "manifest.json"]:
        sums.append("%s  %s" % (sha256_of(OUT / rel), rel))
    sums += tile_lines
    (OUT / "SHA256SUMS").write_text("\n".join(sums) + "\n", encoding="utf-8")

    total = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
    biggest = max((p.stat().st_size, str(p.relative_to(OUT))) for p in OUT.rglob("*") if p.is_file())
    print("total %.1f MB, largest %s %.2f MB" % (total / 1e6, biggest[1], biggest[0] / 1e6))


if __name__ == "__main__":
    main()
