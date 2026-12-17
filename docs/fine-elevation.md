# Fine Earth relief

`src/fineElevation.ts` reads elevation for close views directly in the
browser from public archives. It needs no server of our own and no keys. It
builds on `@dajiaohuang/orbcraft/data/relief-window`, which is documented in
orbcraft `docs/relief-window.md`, and requires the `geotiff` package. The
global 60″ NOAA layer in `docs/elevation.md` remains the overview and the
fallback when this module has no data.

```ts
const fine = createFineElevation()
const r = await fine.load([west, south, east, north], width, height, signal)
// r.values: Float32Array, north-up, row-major, cell centres, metres, NaN = missing
// r.sources, r.sourceIndex (255 = missing), r.layers, r.arcSeconds, r.datum, r.failures
```

The limits are 3° × 3° and 1024 × 1024 cells. `east` may exceed 180. Each
cell takes the exact source sample that contains its centre, with no
interpolation. Wide windows read COG overviews, which are aggregates. In that
case the source has `overview: true`, and `arcSeconds` gives the spacing that
was read. Pass `{exact: true}` to read full-resolution samples only.

## Sources

| Layer | Use | Spacing | Datum | Endpoint (CORS + Range checked 2026-12-17) | Fallback |
| --- | --- | --- | --- | --- | --- |
| Copernicus DEM GLO-30 | land, top | 1″ (lon 1–9″ above 50°) | EGM2008 | OpenTopography `opentopography.s3.sdsc.edu/raster/COP30` | GLO-90 |
| Copernicus DEM GLO-90 | land fallback | 3″ | EGM2008 | OpenTopography `…/raster/COP90` | sea layer |
| ETOPO 2022 15″ ice surface | sea floor, ice, base | 15″ | EGM2008 | NOAA `ngdc.noaa.gov/…/15s_surface_elev_gtif` | GEBCO |
| GEBCO 2023 (ice surface) | sea fallback | 15″ | MSL | OpenTopography `…/raster/GEBCOIceTopo` | none, NaN |

Composition starts with the sea layer as the base. Copernicus samples replace
it, with one exception. Copernicus sets open sea to exactly 0 m, so a 0 above
a negative sea floor keeps the sea floor. Land below sea level is non-zero,
for example −432 m at the Dead Sea, so it is kept.

Copernicus is a surface model (DSM). It includes forest canopy and buildings,
and it flattens water bodies to their surface. ETOPO and GEBCO report the ice
surface over ice sheets. GEBCO's MSL datum can differ from EGM2008 by up to
about 2 m. If GEBCO stands in, `datum` lists both datums.

## Access findings

- The official AWS buckets `copernicus-dem-30m` and `copernicus-dem-90m`
  serve ranges but send no CORS headers, and they refuse preflight requests
  (403). Browsers cannot read them directly.
- The OpenTopography SDSC bucket reflects the request origin and exposes
  `Content-Range` and `ETag`. It returns 404 with CORS headers for absent
  tiles, so the module treats a 404 as open sea.
- NOAA sends `Access-Control-Allow-Origin: *` but exposes neither
  `Content-Range` nor `ETag`. `revealRangeHeaders` derives the total from a
  HEAD request's Content-Length.
- In real Chromium 1255 on the origin `https://worldoforbcraft.github.io`,
  loads produced no CORS errors. Cold loads took 1.5–18 s. A repeated window
  took 126 ms from cache, including when offline. When offline, a new window
  returns `missing = width × height` and lists the failures for all four
  layers. With NOAA blocked, GEBCO filled the sea.
- In Bun, the coldest windows were a 3° × 3° window at 1024² (8″ overview,
  22.7 s) and a 0.25° window at 900² (native 1″, 20.2 s).

The live scripts are in `.local/fine/`: `live.ts` runs in Bun, and
`harness.ts` with `browser.mjs` runs in Chromium through Playwright.

## Licences and attribution

Show `r.sources` with the view.

- Copernicus DEM: © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH
  2014–2018, provided under COPERNICUS by the European Union and ESA, all
  rights reserved. The Copernicus DEM licence permits free use, including
  commercial use, provided this notice is kept.
- OpenTopography distributes these files. Credit OpenTopography. The bucket
  backs OpenTopography's own services and is not a documented direct-download
  API, so its paths could change. If they do, the layers fall back and the view
  shows the 60″ NOAA layer.
- ETOPO 2022: NOAA NCEI, CC0 1.0, doi:10.25921/fd45-gt74. Not for navigation.
- GEBCO 2023: GEBCO Compilation Group (2023), GEBCO 2023 Grid,
  doi:10.5285/f98b053b-0cbc-6c23-e053-6c86abc0af7b. Free to use with
  attribution, not for navigation, and must not imply endorsement.
