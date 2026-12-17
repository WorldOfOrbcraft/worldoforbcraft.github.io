# Aral Sea, observed 1989–2021

Seven modern observation stages of the Aral Sea: 1989, 2000, 2006, 2009, 2014, 2018 and 2021. They show the Small Aral separating, the Large Aral breaking up and the Eastern Basin drying out. These are satellite observations, not a palaeolake reconstruction.

Each `stages/<id>.geojson` holds one calendar year of the **JRC Global Surface Water (GSW) Yearly Water Classification History v1.4**, class 3 *permanent water*. A pixel is in class 3 when it was water in every valid Landsat observation that year. The polygons are cut from the classification itself. None was drawn by hand, coloured from imagery or derived from elevation. Each separate water body is a feature named after the basin seeds it holds, for example `small` or `west+east`.

| Stage | Drawn area | What it shows |
| --- | --- | --- |
| 1989 | 39 407 km² | The Small and Large Aral are still linked by a narrow channel through the Berg Strait. |
| 2000 | 26 298 km² | The Small Aral is separate. The Large Aral is one water body. |
| 2006 | 16 609 km² | The Western and Eastern Basins are joined by a channel. Tshche-Bas and the Central Aral are separate. |
| 2009 | 8 927 km² | Eastern Basin permanent water remains only in its western trough. |
| **2014** (default) | 7 282 km² | The Eastern Basin has no permanent water, only 2 993 km² of seasonal water across the whole mask. |
| 2018 | 8 840 km² | The eastern trough holds water all year again. |
| 2021 | 5 811 km² | The Eastern Basin is seasonal only. |

**Season.** Each stage is an annual aggregate, not a single date. "Permanent" here means water persisted all year, which gives every year the same rule. The index lists seasonal water (class 2, not drawn) and missing observations (class 0 inside the GSW 1984–2021 maximum extent) for each stage as `seasonalWaterKm2` and `noDataKm2`. Missing data is never treated as dry land.

**Cross-check.** The areas were compared with Micklin et al. 2020, Table 4.1, which measures single dates on MODIS and Landsat images. 1989 total: ratio 0.99. 2014: Small Aral 1.04, Western Basin 1.10, Tshche-Bas 1.01, and the Eastern Basin is 0 in both sources. In 2009 and 2018 the annual and single-date figures differ by 25 % and 9 %. Details are in `verification.json`.

**Generalisation.** Water patches under 1 km² are dropped, enclosed gaps under 0.25 km² are filled and edges are simplified by up to 0.0004°. An authored mask cuts off the Amu Darya and Syr Darya deltas. Every amount is reported. The pixel-level agreement with GSW class 3 is 98.1–99.8 % precision and 98.8–99.7 % recall.

**Licence and credit.** Source: EC JRC/Google. Pekel, J.-F., Cottam, A., Gorelick, N. & Belward, A. S. (2016) *High-resolution mapping of global surface water and its long-term changes*, Nature 540, 418–422, doi:10.1038/nature20584. © European Union 1995–2021, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes: clipped, class 3 only, generalised and vectorised by Orbcraft. Source rasters are not redistributed here. Their URLs and SHA-256 are in `index.json`.

Rebuild with `tools/paleo/aral/fetch.sh`, then `build.py`, then `verify.py`.

[简体中文](README.zh-Hans.md)
