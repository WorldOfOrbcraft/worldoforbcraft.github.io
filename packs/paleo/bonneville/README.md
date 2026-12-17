# Lake Bonneville water history

Three water extents of the Bonneville basin (Utah, Nevada, Idaho), in the `WaterHistory` format of `src/paleo/shorelines.ts` (same layout as `paratethys/`). Coordinates are present-day WGS 84 longitude (east positive) and latitude (north positive) in degrees; levels are metres; areas use R = 6371008.8 m.

| Stage | Age | Level | Area | What it is |
| --- | --- | --- | --- | --- |
| `bonneville-highstand` (first frame) | ~18 ka (`ageMa` 0.018) | 1551 m | 51,493 km² | Observed high-shoreline outline, as deformed today |
| `provo-stage` | ~15 ka (0.015) | 1452 m | 37,882 km² | Glacial-isostatic model reconstruction after the Bonneville Flood |
| `great-salt-lake-2016` | present (0) | none (two arms: 1278.66 / 1277.65 m) | 2,472 km² | **Modern reference**, autumn 2016 LiDAR; not a palaeo stage |

Suggested view: centre `[-112.943, 40.511]` (centroid of the highstand outline), bounds `[-114.5, 37.76, -111.31, 42.7]` (also in `index.json` → `view`), default stage `bonneville-highstand`.

## Rebound: why no stage is a modern contour

After the lake fell, the basin floor rebounded unevenly. A shoreline formed at one water level therefore stands at different heights today: the highstand features measured by Chen & Maloof and Currey span 1551–1626 m (274 features), the Provo features 1441–1502 m (112 features). Only 7 % of the highstand and 13 % of the Provo features lie within 5 m of a single elevation, so a constant-elevation contour on a modern DEM would be wrong by tens of metres in the basin centre.

- **Highstand**: the polygon follows the surveyed shoreline polylines where they are today, so rebound does not enter its outline.
- **Provo**: extent = lake level minus palaeotopography, where palaeotopography is the modern surface minus the modelled rebound (`RSL_lake`) at 15 ka. The model's level plus rebound reproduces the 274 + 112 measured elevations with RMS 3.8 m and 5.1 m (a constant level gives 35.7 m and 22.9 m).
- Run at 18 ka, the same procedure reproduces the observed highstand outline: IoU 0.955, area 51,074 vs 51,490 km², model volume 10,187 km³ vs 10,300 km³ (Chen & Maloof 2017, as quoted by Austermann et al.).

## Evidence and licence

| Source | Used for | Exact locator | Licence |
| --- | --- | --- | --- |
| [UGRC Utah Historic Lake Bonneville](https://gis.utah.gov/products/sgid/water/historic-lake-bonneville/), derived from [Chen & Maloof 2017](https://doi.org/10.1016/j.quascirev.2016.12.019) | highstand geometry | ArcGIS item `fb95503ddf904428af3f308eca0eff6e`, layer 0, one polygon with 329 holes, 1,215,582 vertices | CC BY 4.0 (item licence); data supplied as is |
| [Austermann et al. 2019 datasets, Zenodo 10.5281/zenodo.3576251](https://doi.org/10.5281/zenodo.3576251) ([paper](https://doi.org/10.1016/j.epsl.2019.116006)) | Provo geometry, levels, rebound check | `LakeBonneville_NAICE_l20.ump02p25.lmp5VM5.mat` (`topo_lake`, `lake`, `RSL_lake`, `lake_level`; slice 15.0 ka) and the shoreline-elevation `.xlsx` | CC BY 4.0 |
| [UGRC Utah Great Salt Lake Water Level 2016](https://gis.utah.gov/products/sgid/elevation/lidar/) | modern reference | ArcGIS item `015723bdb92447f788471450c8fcab16`, two polygons (South, North) | CC BY 4.0 (item licence); data supplied as is |
| [Oviatt 2015](https://doi.org/10.1016/j.quascirev.2014.12.016) (via Austermann et al.) | ~18 ka highstand, ~15 ka end of Provo | cited only | not redistributed |

The three GeoJSON files are adaptations of CC BY 4.0 data (changes: simplification, contouring, RFC 7946 rewinding). Attribute UGRC, C. Y. Chen & A. C. Maloof, and J. Austermann et al.; the full credit string is in `index.json`.

Not shipped: the rebound-corrected Adams & Bills (2016) polygons on Utah DNR ArcGIS Online. Their licence text only says "cite authors" and the chapter is Elsevier-copyrighted, so redistribution is unclear; they were used locally only as an independent check (below).

## Accuracy

- Highstand: no horizontal accuracy is stated by UGRC. Raw vertex spacing is about 7 m. The file is a Douglas-Peucker simplification (10 m tolerance, topology preserving, holes kept) from 1,215,582 to 83,279 vertices; the farthest source vertex is 11.9 m from the published outline, area changes by 0.006 %, IoU with the source 0.9996. The source exterior ring and one hole self-touch at a vertex; the published file is valid.
- Provo: model grid 0.0167° (about 1.9 km × 1.4 km), shoreline traced at sub-cell resolution; boundaries are blocky at that scale and features narrower than about 2 km are not resolved. Components under 10 km² were dropped (4 parts, 8.8 km²). The level is uncertain by several metres (RMS about 5 m); on gentle slopes that moves the shoreline by kilometres.
- Great Salt Lake 2016: LiDAR QL1/QL2, 10 cm vertical RMSE; simplified at 5 m.

## Reproduce and verify

```
python -I tools/paleo/bonneville/fetch.py --crosscheck   # raw inputs + SHA-256 receipts into .local/paleo/bonneville/raw (model file 385 MB)
python -I tools/paleo/bonneville/extract.py              # stages/*.geojson
python -I tools/paleo/bonneville/index.py                # index.json
python -I tools/paleo/bonneville/verify.py               # offline; writes verification.json
```

`verify.py` runs offline from the pack and the raw files. It checks the format (RFC 7946, ring winding, validity, < 4 MiB, SHA-256 of each file), receipts and licences, the highstand against the unmodified UGRC polygon, the isostasy residuals above, the 18 ka method validation, nesting of the stages (Provo and the 2016 lake lie inside the highstand), and the quoted numbers. As an independent third source it compares the stages with the Adams & Bills rebound-corrected polygons: IoU 0.992 (highstand, their area 51,576 km²) and 0.960 (Provo, their area 38,149 km²). See `verification.json`.

## Limitations

- Only the highstand is an observed outline; Provo is a model reconstruction, not a mapped shoreline.
- Ages are rounded in the source: about 18 ka and about 15 ka. 15 ka is a representative time inside a Provo plateau of about 15.6–14.5 ka.
- Not mapped: the 22–19 ka transgression, the flood trough (about 1437 m at 17.9 ka), the post-Provo regression and later stages. The 2016 polygon is a dated modern reference at a historic low and excludes small ponds outside the two arms.
- Levels are metres in the sources' datum (NAVD 88 for the measured shoreline data); the lake-level curve's datum is not stated. No tectonic or horizontal displacement is restored.

[简体中文](README.zh-Hans.md)
