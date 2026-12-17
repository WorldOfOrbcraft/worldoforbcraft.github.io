# Earth relief data

The page loads only the 1024 × 512 preview from this build. The 12288 × 6144 tiles documented below are local comparison fixtures. The [hydro pack](hydro.md) supplies the finer 60″ grid for rendering and point queries. [Fine elevation](fine-elevation.md) covers optional online detail.

The demo uses the NOAA NCEI ETOPO 2022 v1 worldwide 60-arcsecond ice-surface
GeoTIFF. It contains terrestrial elevation, the surface of the Greenland and
Antarctic ice sheets, and seafloor bathymetry, all in metres relative to the
EGM2008 geoid. NOAA publishes it under CC0 1.0. It supports globe visualization.
NOAA specifies that the dataset is unsuitable for navigation.

- NOAA National Centers for Environmental Information (2022), [ETOPO 2022 15 Arc-Second Global Relief Model](https://doi.org/10.25921/fd45-gt74), accessed 2026-12-17. The assets use the published 60-arcsecond derivative.
- MacFerrin et al. (2025), [The Earth Topography 2022 (ETOPO 2022) global DEM dataset](https://doi.org/10.5194/essd-17-1835-2025).
- [NOAA source metadata and CC0 dedication](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.dem%3Aetopo_2022).

## Grid contract

The source GeoTIFF is a 21,600 × 10,800 pixel-area grid with EPSG:9518
(WGS 84 and EGM2008), upper-left outside corner (-180°, 90°), and NoData
-99999. The demo covers the same geographic extent with 12,288 × 6,144
pixels, a spacing of 0.029296875° (105.46875 arcseconds, about 3.26 km
at the equator). Area-weighted averages in geographic grid coordinates
preserve the original vertical datum. The output rounds each mean to the
nearest metre with ties to even. The coarser grid smooths fine terrain and
depth extremes, especially around summits, trenches, and coastlines.

For zero-based column x and row y, the pixel centre is
lon = -180 + (x + 0.5) × 360 / width and
lat = 90 - (y + 0.5) × 180 / height. Longitude wraps at the antimeridian.
The north and south rows represent the last half-cell from each pole. There
are no duplicate antimeridian columns or extra polar rows.

Each of the 288 files named {col}-{row}.bin.gz is an independent gzip stream
containing exactly 524,288 bytes after decompression. Samples are signed
16-bit little-endian integers in row-major order, from the northwest to the
southeast of each tile. The output dimensions divide exactly into 512 × 512
tiles, so all tiles are full. -32768 is reserved for NoData. This build has no
missing samples. The overview is an uncompressed 1024 × 512 grid with the same
encoding and extent, computed from the means of 12 × 12 blocks of the
integer detail raster.

## Rebuild

Use Python 3.11 or newer. Run from the site repository root and target a new,
empty output directory to compare regenerated output with the shipped files.

    rtk proxy python tools/elevation_download.py .local/elevation/noaa-surface.tif
    rtk proxy uv run --with rasterio==1.5.2 python tools/elevation_build.py .local/elevation/noaa-surface.tif .local/elevation/regenerated --width 12288

The manifest records the source SHA-256. Generation reads back every tile and
the overview, checks both polar rows through near-pole anchors, validates
ocean and land anchors, and reports the encoded range and quantization error.

The delivered samples range from -10,692 m to 7,533 m. The Everest and
Challenger Deep area samples are 7,419 m and -9,577 m at the tested coordinates.
The near-North-Pole and near-South-Pole samples are -4,186 m and 2,802 m. An
independent overlap-weighted comparison of 1,040 cells against the original
grid, including tile edges, the antimeridian and both polar rows, measured
0.4993 m maximum and 0.2828 m RMS differences. The largest compressed tile
is 443,861 bytes, and the asset bundle occupies about 98.53 MB.
