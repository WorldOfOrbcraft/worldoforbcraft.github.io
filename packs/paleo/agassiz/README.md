# Glacial Lake Agassiz and Lake Ojibway

[简体中文](README.zh-Hans.md) · [Machine-readable index](index.json) · [Verification report](verification.json)

This pack has 13 stages, one per time slice. Each stage is a GeoJSON FeatureCollection in present-day geographic degrees, east and north positive. The stages run from the first Red River lake at 12 ¹⁴C ka BP (14.1 cal ka BP) to the last mapped confluent Agassiz–Ojibway lake at 7.7 ¹⁴C ka (8.45 cal ka). The first and default stage, `c14-7-8ka` (8.6 cal ka, 669,175 km²), is the widest. Barlow–Ojibway appears as a separate feature at 9.5, 9.0 and 8.5 ¹⁴C ka, and from 8.0 ¹⁴C ka the source draws one confluent body. No lake appears in the 7.6 ¹⁴C ka slice (8.4 cal ka), after drainage.

The polygons are the `SYMB = 'LAKE'` polygons of Dyke, Moore & Robertson 2003, *Deglaciation of North America*, Geological Survey of Canada Open File 1574, [doi:10.4095/214399](https://doi.org/10.4095/214399). The repository record gives the Open Government Licence – Canada. Contains information licensed under the Open Government Licence – Canada. Orbcraft dissolved adjacent LAKE polygons, selected the Agassiz and Ojibway bodies with seed points and reprojected them from NAD27 Lambert conformal conic. No vertex was removed, nothing was hand drawn, and no DEM was flooded. `levelM` is null because the source maps extent only and the lake surface was tilted by isostatic rebound.

The Chinese README gives the stage table, the error budget, the limitations and the reproduction commands under `tools/paleo/agassiz/`.
