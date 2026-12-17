# Lake Mega-Chad (Holocene)

[简体中文](README.zh-Hans.md) · [Machine-readable index](index.json) · [Verification report](verification.json)

**This is a modern-elevation constraint experiment, not a palaeo-DEM or a traced palaeoshoreline.** Each stage floods today's NOAA ETOPO 2022 60″ surface (CC0, EGM2008, unresampled) to a lake level published by the original authors. Water is every cell lower than that level that connects 4-wise to present Lake Chad. No open-licence vector outline from the original authors was found, so no published map was traced.

| Stage | Level | Age | Area (this pack) | Basins |
| --- | --- | --- | --- | --- |
| `highstand-325m` (default, first frame) | 325 m | null (highstand 11.5–5.0 ka) | 345,746 km² | Chad + Bodélé joined |
| `brief-fall-308m` | 308 m | 0.006 Ma (CH46, 6.0 ± 0.3 ka) | 284,276 km² | joined |
| `chad-alone-286m` | ≤ 286 m | null (past thousand years) | 27,337 km² | Chad only |

Sources for the levels are Armitage, Bristow & Drake 2015, *PNAS* 112:8543, [doi:10.1073/pnas.1417655112](https://pmc.ncbi.nlm.nih.gov/articles/PMC4507243/), and Leblanc et al. 2006, *Palaeo3* 239:16–27. Each stage in `index.json` names its section and quotation.

The modern grid reproduces both thresholds the papers describe, and neither value was fed into the build. The Chad and Bodélé basins join at 290 m at 15.94° E, 13.23° N on the Bahr el Ghazal. The papers give 287 m and 288 m for that sill. The lake overflows towards the Benue at 325 m at 15.31° E, 10.28° N, which matches the Mayo Kebbi overflow at 325 m. The highstand area is 1.7 % above Leblanc's ~340,000 km² and 4.2 % below the 361,000 km² cited by Armitage et al. The 329 m and 339 m shorelines would overflow modern terrain, so they are not drawn. The Bodélé lake after separation has no published level and is left out.

Rebuild and check, from the repository root:

```sh
rtk proxy bun tools/paleo/megachad/build.ts [../worldoforbcraft.github.io/assets/hydro]
rtk proxy python -I tools/paleo/megachad/verify.py [hydroDir]
```

`verify.py` uses only numpy, scipy and shapely. It re-reads the checksummed tiles, recomputes every stage and the two thresholds, and checks RFC 7946 winding, validity, SHA-256 and the 4 MB limit. Every cell centre must agree with the polygons, and 0 cells disagree. Limitations are listed in `index.json`.
