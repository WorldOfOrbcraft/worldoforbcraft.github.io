#!/usr/bin/env python3
"""Download the pinned NASA source images into .local/surface/src.

Usage:  python tools/surface/fetch.py [--only day,night,clouds]

Every file is checked against the size and SHA-256 in sources.json; a mismatch
is an error and the file is left for inspection under a .bad suffix.
GeoTIFF headers (first 256 KiB only) are also fetched so verify.py can read the
georeferencing of the matching full GeoTIFFs without downloading them.
"""
import argparse
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC_DIR = ROOT / ".local" / "surface" / "src"
UA = {"User-Agent": "Mozilla/5.0 (orbcraft surface asset fetch)"}
HEAD_BYTES = 256 * 1024


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url, dest, byte_range=None):
    headers = dict(UA)
    if byte_range:
        headers["Range"] = "bytes=%d-%d" % byte_range
    req = urllib.request.Request(url, headers=headers)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(req, timeout=300) as r, open(tmp, "wb") as out:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            out.write(chunk)
    tmp.replace(dest)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="comma separated source ids")
    args = ap.parse_args()
    spec = json.loads((Path(__file__).parent / "sources.json").read_text(encoding="utf-8"))
    wanted = set(args.only.split(",")) if args.only else None
    SRC_DIR.mkdir(parents=True, exist_ok=True)
    failed = False
    for s in spec["sources"]:
        if wanted and s["id"] not in wanted:
            continue
        dest = SRC_DIR / s["file"]
        if not dest.exists():
            print("download", s["downloadUrl"])
            download(s["downloadUrl"], dest)
        size, digest = dest.stat().st_size, sha256_of(dest)
        if size != s["bytes"] or digest != s["sha256"]:
            bad = dest.with_suffix(dest.suffix + ".bad")
            dest.replace(bad)
            print("MISMATCH %s: size %d (want %d) sha256 %s (want %s) -> %s" % (s["file"], size, s["bytes"], digest, s["sha256"], bad.name))
            failed = True
            continue
        print("ok", s["file"], digest)
        head = s.get("geotiffHeadFile")
        if head and not (SRC_DIR / head).exists():
            print("download GeoTIFF header", s["geotiffUrl"])
            download(s["geotiffUrl"], SRC_DIR / head, (0, HEAD_BYTES - 1))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
