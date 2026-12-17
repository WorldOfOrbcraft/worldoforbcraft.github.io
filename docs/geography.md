# Geography data

Source: [Natural Earth 1:10m cultural](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/) and [physical vectors](https://www.naturalearthdata.com/downloads/10m-physical-vectors/), version 5.1.2 for populated places (other layer versions unconfirmed), downloaded 2026-12-17. Natural Earth states its data are [public domain](https://www.naturalearthdata.com/about/terms-of-use/). Credit: Natural Earth, naturalearthdata.com.

Natural Earth represents de facto boundaries by default. Boundaries and names are for visualization and do not imply a position on sovereignty or disputes. The land boundary layer does not independently include every disputed line.

Reproduce: download the following official archives from `https://naturalearth.s3.amazonaws.com/10m_cultural/` for the first two and `https://naturalearth.s3.amazonaws.com/10m_physical/` for the rest into `.local/geography/`, then run `rtk proxy uv run --with pyshp --with shapely python tools/geography.py`. Pin dependencies for exact reproduction: pyshp 3.2.0, shapely 2.2.0. SHA-256:

```
ne_10m_admin_0_boundary_lines_land.zip 16ead035f539c8b6c23650c5845d86ad3556553e7456bdf9b4730210f26aacbe
ne_10m_populated_places.zip cd149186f03d2603e0410da399b980a4357d0ac32d3a2305a49ed3dffcc41d7b
ne_10m_coastline.zip bfa04cdbcbef07ef90dfca1dabb48062eca29900a113df0f389303e255484017
ne_10m_lakes.zip 0803a06f9c3cb4671d89b68c48b142aad9366ba40f665245e12a913fbc61722a
ne_10m_rivers_lake_centerlines.zip ded71b01870855ccfe19b51f2ec14c9bb48fae23c0e9f3c11974d426433b5c38
```

Cities: 7,342 records; `id` is Natural Earth ID, `pop` is POP_MAX estimate, `country` is ADM0NAME, `capital` is ADM0CAP. Chinese names are NAME_ZH with English fallback. Vector FeatureCollections: countries 515, coasts 4,133, rivers 1,473, lakes 1,355 features. Coordinates are longitude/latitude degrees, WGS84; geometries simplified by 0.01 degrees with topology preservation per feature. Lakes are polygons; other layers are lines. Simplification is for display, not measurement.
