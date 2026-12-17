"""Download the official NOAA GeoTIFF using checked HTTP byte ranges."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen
import argparse
import shutil

URL = (
    "https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/"
    "60s/60s_surface_elev_gtif/ETOPO_2022_v1_60s_N90W180_surface.tif"
)
BLOCK = 4_000_000


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--workers", type=int, default=8)
    options = parser.parse_args()
    output = options.destination
    output.parent.mkdir(parents=True, exist_ok=True)
    with urlopen(Request(URL, headers={"Range": "bytes=0-0"}), timeout=30) as response:
        size = int(response.headers["Content-Range"].split("/")[1])

    def download(start):
        stop = min(start + BLOCK, size) - 1
        part = output.with_suffix(f".part-{start}")
        if part.is_file() and part.stat().st_size == stop - start + 1:
            return part
        for attempt in range(3):
            try:
                request = Request(URL, headers={"Range": f"bytes={start}-{stop}"})
                with urlopen(request, timeout=45) as response:
                    if response.headers["Content-Range"] != f"bytes {start}-{stop}/{size}":
                        raise ValueError("Unexpected Content-Range")
                    data = response.read()
                if len(data) != stop - start + 1:
                    raise ValueError("Truncated range")
                part.write_bytes(data)
                return part
            except (OSError, ValueError):
                if attempt == 2:
                    raise

    with ThreadPoolExecutor(max_workers=options.workers) as executor:
        parts = list(executor.map(download, range(0, size, BLOCK)))
    partial = output.with_suffix(".assembling")
    with partial.open("wb") as sink:
        for part in parts:
            with part.open("rb") as source:
                shutil.copyfileobj(source, sink)
    partial.replace(output)
    for part in parts:
        part.unlink()
    print(f"{output} ({size:,} bytes)")


if __name__ == "__main__":
    main()
