# East Juyan Lake (Sogo Nuur), dried and refilled, observed 1990–2021

Nine modern observation stages of East Juyan Lake (东居延海, Sogo Nuur), the terminal lake of the Heihe (Ejina) River in Ejin Banner, Inner Mongolia. The lake shrank, was dry by 1992, briefly held water again in 1998, and was refilled by managed Heihe releases from 2002. These are satellite observations, not a palaeolake reconstruction.

Each stage is one calendar year of the **JRC Global Surface Water (GSW) Yearly Water Classification History v1.4**. The polygons are cut from the classification itself. None was drawn by hand, coloured from imagery or derived from elevation. Each stage has three layers:

- `stages/<id>.geojson`: class 3 *permanent water*, meaning water in every valid Landsat observation that year. This file is compatible with the other paleo packs and **may be an empty FeatureCollection**.
- `stages/<id>.context.geojson`: class 2 *seasonal water* (`layer: "seasonal"`) and class 0 *no valid observation* (`layer: "noData"`) on the lake bed, plus `layer: "belowThreshold"` in 1992 (see below). These are overlays and must not be filled as lake water.
- `stages/bed.geojson`: the lake bed, shared by every stage. It is the GSW 1984–2021 maximum-extent component containing one seed point (101.25° E, 42.29° N), 63.5 km². The layers never overlap and together restore every class 0, 2 and 3 pixel on the bed. Any part of the bed in none of them was observed that year and was never water.

| Stage | State | Permanent | Seasonal | No data | What it shows |
| --- | --- | --- | --- | --- | --- |
| 1990 | permanent-water | 28.9 km² | 2.7 | 11.6 | Still a lake. Only August and September are observed. |
| 1991 | permanent-water | 10.8 km² | 12.2 | 6.3 | Shrinking. The water area falls from 20.7 km² in March to 1.7 km² in September. |
| 1992 | **no-water-observed** | — (empty) | 0 | 11.8 | August and September observations (whole bed, then half) show no lake surface at the detection floor; 14 scattered water pixels are listed separately. |
| 1998 | permanent-water | 19.2 km² | 0.2 | 17.7 | Short-lived return of water. Only September is observed. |
| 2001 | **seasonal-only** | — (empty) | 3.1 | 6.0 | No permanent water before the diversion, only marginal patches. |
| 2002 | **seasonal-only** | — (empty) | 36.7 | 6.0 | Heihe water arrives: 10–26 km² of water each month from July to October. |
| 2005 | permanent-water | 33.6 km² | 11.0 | 6.0 | A year-round lake again. |
| **2019** (default) | permanent-water | 35.2 km² | 22.9 | 0.09 | High water. |
| 2021 | permanent-water | 35.4 km² | 12.0 | 0 | The lake is maintained and the margins are drier. |

**Empty stages and dryness.** `emptyStages` lists stages whose main file has no features: `y1992`, `y2001` and `y2002`. Use `state` to tell them apart. A stage is called dry (`no-water-observed`) only when two conditions hold:

1. The yearly classes have less than 0.05 km² of water on the bed and at least 75 % of the bed observed.
2. The GSW Monthly History shows no water on the bed in any month, and at least two April–October months each observe at least half the bed.

Missing observations are never counted as dry land. In the 1990s Landsat 5 saw the bed in only 1–2 months a year. "Dry" in 1992 therefore means no lake surface at the detection floor in August and September, and "permanent" in 1990 and 1998 means water in the few observed months. `monthlyObservation` gives the coverage and water area for each month. 1993–1996 also look waterless but are too sparsely observed to call dry. 1984–1989 and 1997 are not shown because too little of the bed is observed.

**Water level.** None. No gauge, altimetry or modelled level was used, and `levelM` is `null`.

**Cross-check.** Ma et al. (2024, *Sustainability* 16:211, doi:10.3390/su16010211) give these annual NDWI lake extents: 1990 54.39 km², 1991 31.72, 2002 25.07, 2019 69.10 (their largest), 2021 45.82. They list 1992, 1995 and 2001 among the dry years. The comparable GSW figure is permanent plus seasonal water: 31.6, 23.0, 36.7, 58.0 and 47.4 km². The two methods use different boundaries and season rules, and GSW is unobserved over 11.6 km² in 1990. The comparison is a sanity check, not a calibration.

**Known artefacts and limits.** In 2002, regular diagonal stripes inside the July–October lake are observed but never classed as water, so the 2002 seasonal area is a lower bound. About 6 km² on the outer rim of the bed is class 0 in every year from 1990 to 2014. These pixels only became water in the later high stands. November–January is never observed. Lop Nur and West Juyan (Gashun Nuur) were considered and rejected: they were dry before the GSW period, and Lop Nur's only GSW water is potash evaporation ponds. See `candidatesNotUsed` and `limitations` in `index.json`.

**Exact pixels.** Nothing is generalised. Every polygon follows the GSW pixel edges: no speck is dropped, no gap is filled, no edge is simplified, and every no-data pixel on the bed, however small the patch, is in the `noData` layer. An independent check (`verification.json`) burns each layer back onto the source grid with GDAL. In all nine stages every class 3, class 2 and class 0 pixel on the bed lands in its own layer and in no other (the 14 sub-threshold 1992 pixels in the `belowThreshold` feature of their class), no layer reaches outside the bed, and the layers do not overlap.

**Scattered pixels below the detection floor.** 1992 has 7 class 3 pixels and 7 class 2 pixels on the bed: 14 pixels, 0.008 km², in specks of at most 4 pixels. A stage needs at least 0.05 km² of a water class to show it as permanent or seasonal water, so these stay out of those layers, the 1992 main file stays empty and the state stays `no-water-observed`. They are listed separately: `y1992.context.geojson` has two extra MultiPolygon features with `layer: "belowThreshold"`, one with `waterClass: "permanent"` (7 pixels) and one with `waterClass: "seasonal"` (7 pixels), each along the exact pixel edges and carrying `pixels`, `gswClass` and `components8`. Each pixel centre is also listed in `belowThresholdWater`. They are not counted as observed dry bed. No other stage has sub-threshold water.

**Licence and credit.** Source: EC JRC/Google. Pekel, J.-F., Cottam, A., Gorelick, N. & Belward, A. S. (2016) *High-resolution mapping of global surface water and its long-term changes*, Nature 540, 418–422, doi:10.1038/nature20584. GSW Yearly Classification and Monthly History v1.4, © European Union 1995–2021, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes: restricted to the East Juyan bed, split into permanent, seasonal and no-data layers and vectorised along exact pixel edges by Orbcraft; the 14 sub-threshold 1992 water pixels are kept out of the permanent and seasonal layers and listed separately (`belowThreshold` layer and pixel centres). Ma et al. 2024 (CC BY 4.0) is cited for numbers only. Source rasters are not redistributed here. Their URLs and SHA-256 are in `index.json`.

To rebuild, run `tools/paleo/juye/fetch.sh` with `JUYE_MONTHLY="1990 1991 1992 1998 2001 2002 2005 2019 2021"`, then `build.py`, then `verify.py`. The build reuses the GSW reader in `tools/paleo/aral`.

[简体中文](README.zh-Hans.md)
