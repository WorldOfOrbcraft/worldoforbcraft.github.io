"""Build and verify the website elevation assets from NOAA's source GeoTIFF."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np
import rasterio
import rasterio.warp
from rasterio.enums import Resampling

from elevation_download import URL

TILE = 512
MISSING = -32768
BOUNDS = (-180, -90, 180, 90)
ANCHORS = {
    "Everest area": (86.925, 27.988, 5500, 8900),
    "Challenger Deep area": (142.2, 11.37, -11200, -7700),
    "central Pacific": (-130, 0, -6500, -2500),
    "central Sahara": (10, 25, 100, 1700),
    "near North Pole": (0, 89.9, -5500, -1000),
    "near South Pole": (0, -89.9, 2300, 3300),
}


def encode(samples):
    valid = samples.compressed()
    if not np.isfinite(valid).all() or np.any((valid <= MISSING + 0.5) | (valid >= 32767.5)):
        raise ValueError("Valid source values outside the encoded range")
    rounded = np.ma.round(samples).filled(MISSING).astype("<i2")
    error = np.max(np.abs(valid - np.rint(valid)))
    if error > 0.5:
        raise ValueError(f"Quantization error {error} exceeds half a metre")
    return rounded, float(error)


def anchor_report(grid):
    height, width = grid.shape
    report = {}
    for label, (lon, lat, low, high) in ANCHORS.items():
        col = int((lon + 180) * width / 360)
        row = int((90 - lat) * height / 180)
        value = int(grid[row, col])
        if not low <= value <= high:
            raise ValueError(f"{label}: unexpected sample {value} m")
        report[label] = value
    return report


def write_tile(output, grid, col, row):
    tile = grid[row * TILE:(row + 1) * TILE, col * TILE:(col + 1) * TILE]
    data = tile.tobytes()
    path = output / f"{col}-{row}.bin.gz"
    path.write_bytes(gzip.compress(data, compresslevel=6, mtime=0))
    if gzip.decompress(path.read_bytes()) != data:
        raise ValueError(f"Tile verification failed for {path}")
    return path.stat().st_size


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--width", type=int, choices=(8192, 12288, 16384), default=8192)
    args = parser.parse_args()
    width = args.width
    height = width // 2
    args.output.mkdir(parents=True, exist_ok=True)
    if any(args.output.iterdir()):
        parser.error("Output directory must be empty")

    with rasterio.open(args.source) as source:
        expected = rasterio.transform.from_bounds(*BOUNDS, 21600, 10800)
        if ((source.width, source.height) != (21600, 10800)
                or not source.transform.almost_equals(expected, precision=1e-10)
                or not source.crs or not source.crs.is_geographic):
            raise ValueError("Source must be the global 60-arcsecond ETOPO surface GeoTIFF")
        source_nodata = source.nodata
        print(f"Source metadata: {source.crs}, nodata={source.nodata}, tags={source.tags()}")
        # Read full resolution once so that embedded TIFF overviews cannot influence resampling.
        native = source.read(1, masked=True)
        for label, (lon, lat, low, high) in ANCHORS.items():
            sample = native[source.index(lon, lat)]
            if not low <= sample <= high:
                raise ValueError(f"{label}: unexpected source sample {sample} m")
        grid_float = np.full((height, width), MISSING, dtype=np.float32)
        rasterio.warp.reproject(
            source=native.filled(MISSING), destination=grid_float,
            src_transform=source.transform, dst_transform=rasterio.transform.from_bounds(*BOUNDS, width, height),
            src_crs="EPSG:4326", dst_crs="EPSG:4326", src_nodata=MISSING, dst_nodata=MISSING,
            resampling=Resampling.average, num_threads=4,
        )
    grid, error = encode(np.ma.masked_equal(grid_float, MISSING))
    anchors = anchor_report(grid)
    missing_count = int(np.count_nonzero(grid == MISSING))
    if missing_count:
        raise ValueError(f"Unexpected missing global samples: {missing_count}")
    step = width // 1024
    overview, _ = encode(np.ma.array(grid.reshape(512, step, 1024, step).mean(axis=(1, 3))))
    overview_path = args.output / "overview.i16"
    overview_path.write_bytes(overview.tobytes())
    if overview_path.read_bytes() != overview.tobytes():
        raise ValueError("Overview verification failed")
    columns, rows = width // TILE, height // TILE
    tile_keys = [(col, row) for row in range(rows) for col in range(columns)]
    with ThreadPoolExecutor(max_workers=8) as executor:
        sizes = list(executor.map(lambda key: write_tile(args.output, grid, *key), tile_keys))
    with args.source.open("rb") as original:
        source_sha256 = hashlib.file_digest(original, "sha256").hexdigest()
    manifest = {
        "width": width, "height": height, "tileSize": TILE, "columns": columns, "rows": rows,
        "source": "NOAA NCEI ETOPO 2022 v1, 60 arc-second global ice-surface relief",
        "sourceUrl": URL,
        "sourceSha256": source_sha256,
        "sourceResolutionArcSeconds": 60, "sourceNoData": source_nodata,
        "license": "CC0-1.0",
        "sourceReference": "https://doi.org/10.25921/fd45-gt74",
        "units": "m", "registration": "pixel-center", "bounds": BOUNDS,
        "horizontalDatum": "WGS 84", "verticalDatum": "EGM2008 geoid",
        "encoding": "int16-le", "nodata": MISSING, "rowOrder": "north-to-south",
        "columnOrder": "west-to-east", "tileTemplate": "{col}-{row}.bin.gz",
        "overview": {"path": "overview.i16", "width": 1024, "height": 512},
    }
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "anchorsMetres": anchors, "rangeMetres": [int(grid.min()), int(grid.max())],
        "maxQuantizationErrorMetres": error, "missingSamples": missing_count,
        "tiles": len(sizes), "largestTileBytes": max(sizes),
        "assetBytes": sum(p.stat().st_size for p in args.output.iterdir()),
    }, indent=2))


if __name__ == "__main__":
    main()
