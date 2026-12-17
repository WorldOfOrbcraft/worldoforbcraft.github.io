# Late Miocene Paratethys megalake

[简体中文](README.zh-Hans.md) · [Machine-readable index](index.json) · [Verification report](verification.json)

The pack contains water polygons for two stages, each a GeoJSON FeatureCollection in present-day geographic degrees, east and north positive. `transgression-maximum` is the +80 m extent, with the Pannon lake kept as its own feature. Its age is null because the source pairs +80 m with both ~12 and ~10 Ma. `regression-maximum` holds the lowstand lakes, dated 7.9 Ma in Table S2. Its −200 m level is stated only for the central basin.

The polygons come from Fig. 1 of Palcu et al. 2021, *Sci. Rep.* 11, 11471, [doi:10.1038/s41598-021-91001-z](https://www.nature.com/articles/s41598-021-91001-z), CC BY 4.0. The figure was georeferenced from its printed graticule (spherical stereographic, graticule RMS 0.35 px, about 1 km) and classified by legend colour, with nothing drawn by hand. The authors' palaeo-DEM is unpublished, so no DEM is shipped. Areas are within about 6 % of the paper's Table S2, except the Black Sea salt lake, which is 18 % smaller. The Chinese README gives the error budget, limitations and the four reproduction commands under `tools/paleo/paratethys/`.
