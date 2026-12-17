# Earth detail controller

`src/detailController.ts` decides which detail windows the Earth page loads and passes to the renderer. The data stays with the modules that already own it: `hydro.ts` (local 600″ overview and 60″ windows), `fineElevation.ts` (remote DEM), `fineImage.ts` (remote GIBS imagery) and `fineCoasts.ts` (local GSHHG). The controller does not load basin zones; the page schedules those. Tests: `tests/detail-controller.test.ts`. Browser harness: `.local/detail-controller/`.

```ts
const detail = createDetailController(() => requestRender())
// every frame
detail.update(view, {moving, remote, coasts, lakes, webgl})
earth.render(view, forces, overview, detail.details)
if (!detail.drawCoasts(ctx, projectionFor(view), {coasts, lakes})) drawNaturalEarthCoasts()
// on a tap
const p = detail.probe(lon, lat, true)
// status line
const {busy, credits, summary, errors} = detail.stats()
detail.dispose()
```

An optional second argument takes a shared `hydro` instance (the controller then does not dispose it), module factories, a clock, `settleMs` (default 250), the pixel ratio and an `online()` test. Tests use it; the page does not need it.

## What is loaded and when

| Layer | Source | Condition (ground span of the view) | Window |
| --- | --- | --- | --- |
| hydro overview | `assets/hydro` | always, first | the globe at 600″ |
| regional | `assets/hydro` 60″ | ≤ 24° | ≤ 28° each way |
| fine DEM | Copernicus GLO-30/90, ETOPO 15″, GEBCO | `remote`, ≤ 3° | ≤ 3°, ≤ 1024 × 1024 cells |
| day imagery | GIBS Landsat WELD | `remote`, `webgl`, ≤ 16°, ≥ 64 device px/°, a sunlit part, not night mode | ≤ 16°, ≤ 1024 px |
| night lights | GIBS VIIRS | `remote`, `webgl`, ≤ 16°, ≥ 16 device px/°, a night part or night mode | same |
| fine coasts | `assets/coasts` | `coasts` or `lakes`, ≤ 16° | ≤ 16°; GSHHG full ≤ 4°, else high |

- **Screen window.** The viewport is inverted through the page's own d3 projection at 17 × 13 points, edges included. Samples that do not project back within 1 px are off the map. A visible pole is detected by projecting it and inverting it back. Longitudes take the shortest arc that holds every sample, so a view across 180° is one window with `east > 180`. A visible pole, or an arc over 300°, opens the window to 360°. The ground span is the latitude span or the longitude span times the cosine of the latitude nearest the equator, whichever is larger.
- **Resolution.** Fine DEM and imagery ask for the device pixels per degree at the view centre (pixel ratio clamped to 1–2), rounded up to a quarter octave. They are capped at the source (4096 cells/° for the DEM, 4096 px/° day, 256 px/° night). The level is lowered until the window holds the view with a quarter of its size to spare inside 1024 cells. Zooming in therefore raises the level automatically. Zooming back out keeps the finer window while it still holds the view.
- **Margin and snapping.** The margin is up to half the view on each side, limited by the room under the layer's cap. Edges snap outward to a power-of-two degree grid and are trimmed back on the side with slack. A pan inside the margin keeps the window, and re-planning gives the same key. A view wider than a layer's cap gets the cap around its centre, once.
- **Motion.** While `moving` is true nothing starts. A request in flight is aborted when the level changes or when its window no longer touches the view. A result that arrives during motion is held and published when the view settles, if it still serves the view. Large requests start after `settleMs` of stillness.
- **Stale results.** A result is published only if its request is still the current one for that layer. An aborted or replaced request is dropped even if it resolves later.
- **Failures.** Each layer and each lazily loaded module backs off for 4 s, doubling up to 5 min, and is retried by a timer. Errors are listed in `stats().errors` until that layer next succeeds.
- **Offline and `remote: false`.** With `remote: false`, the remote layers are dropped at once and no external URL is requested. Hydro and coasts are same-origin. When `navigator.onLine` is false, nothing remote starts and what is shown stays. An `online` event re-plans.
- **Canvas fallback (`webgl: false`).** The Canvas renderer does not draw detail imagery, so day and night windows are not requested or kept. The fine DEM is still loaded when remote is on, because the probe reads it.
- **First screen.** `fineElevation`, `fineImage` and `fineCoasts` load with `import()`. In the harness bundle (bun `--splitting`) the first screen fetched `page.js` and one shared chunk. geotiff (376 kB plus codec chunks), the fine-elevation and the image chunks loaded only when a remote layer was first needed.
- **Identity.** `details` is a frozen object replaced only when a layer changes. Each layer keeps the object it was loaded with, so `earth.ts` uploads it once. Twenty updates of the same view return the same object (test).

## Probe

`probe(lon, lat, request = false)` reads only data already loaded.

- **Height.** The height comes from the published fine DEM cell when it holds a value. `source` and `datum` are those of the raster that supplied the cell. `arcSeconds` is the coarser of the raster spacing actually read and the window's cell spacing: a 1024-cell window over 1° reports 3.5″ even from GLO-30. A missing fine cell (NaN, source index 255) is not a height. The answer then comes from hydro, labelled `NOAA NCEI ETOPO 2022 v1 60″ (assets/hydro)`, at 60″ where its tile is cached, else 600″. With no data at all the probe returns `undefined`.
- **Spill.** `spill` and `spillArcSeconds` always come from hydro. They are labelled separately, because a 1″ height can sit beside a 60″ or 600″ spill. A spill of `Infinity` means no ocean path reaches the cell.
- **Taps.** `request: true` asks hydro for the local 60″ tile of the point when only the overview covers it. It never contacts a remote source. Repeated taps on the same 60″ cell within 2 s join one request. The page re-probes on the next change.

## Coasts

`drawCoasts` returns `false` while the camera moves, before the fine coasts module and its window are ready, or when the ready window does not cover every visible pixel. In those cases the page draws its Natural Earth lines. The GSHHG credit is in `stats().credits` only while the last draw succeeded.

## Stats

`summary` holds numbers and units only, joined with ` · `, in this order: fine DEM spacing (″), hydro spacing (60″ or 600″), day imagery metres and night imagery metres, for example `3.5″ · 60″ · 61 m`. `credits` lists every source now shown:

- the ETOPO / hydro credit,
- each DEM source that supplied a cell,
- each imagery credit with its date,
- GSHHG when drawn.

## Measured

Measured 2026-12-17 with `.local/detail-controller/run.mjs gpu`: headless Chromium, ANGLE D3D11, RTX 5070 Ti, viewport 960 × 720 CSS px, DPR 1. Remote sources were live; local assets were served from the checkout. Requests were counted per phase by host.

| Phase | Result |
| --- | --- |
| Overview, remote off | published in 0.76 s; 2 same-origin requests |
| Alps zoom 10, remote off | regional 60″ and fine coasts in 0.71 s; 16 same-origin requests and 0 external; `update` 0.18 ms mean, 1.1 ms max |
| Alps zoom 10.5, remote on | fine 1024 × 768 (3.5″) and day 61 m in 15.9 s; OpenTopography 24, NOAA 6, GIBS 12 requests; `update` 0.11 ms mean; render max 40 ms on the upload frame |
| 90 moving frames panning 0.31° | 0 requests; `details` identity unchanged; `drawCoasts` false on all frames; `update` 0.26 ms mean, 0.4 ms max |
| Release | one new window per layer (fine and day) after 8.1 s; then a 0.02° pan: no request, same `details` |
| Zoom 11.5 → 12.5 → 13.5 while loading | 5 aborted requests; final fine 1″ (GLO-30 native), day 31 m in 16.9 s |
| Fiji across 180°, zoom 9 | windows `[179, 181]` for regional, fine and day; fine 15″ over sea (ETOPO 15″), 7″ cells over land |
| Greenland 82° N, zoom 7 | regional and day capped to 28° and 16° around the centre and requested once; idle after 1.9 s (before the fix in this round it re-requested forever) |
| Canvas mode (`webgl: false`) | no GIBS requests |
| Offline (`context.setOffline`) | 0 external requests; the shown fine window kept |
| Remote switched off, then a new close-up | fine and day dropped in the same frame; 0 external requests |
| Tap probe in the Amazon | 600″ → 60″ in 58 ms from one same-origin tile |

## Limits

- **Unhandled AbortError from the DEM path.** Cancelling a fine DEM load whose rasters are already open (warm caches) logs `AbortError: signal is aborted without reason` as an unhandled rejection in the page. It happened about once per cancel (13 in one zoom-cancel phase). The rejection comes from inside Orbcraft's `createReliefWindow` / geotiff block reads, not from this controller's handlers. Results and published windows are correct. Cold-cache cancels and image cancels logged none. It needs a fix in Orbcraft.
- **Resolution versus margin.** At most 1024 cells per side means a 960-pixel-wide close-up at DPR 1 gets about 0.75 cells per pixel, in exchange for the 25 % margin. DPR 2 screens get half their pixel density.
- **Poles.** Near the poles the longitude span exceeds the 3° and 16° caps. Fine and imagery windows are then the cap around the view centre, and the rest of the view uses coarser layers.
- **Untested here.** SwiftShader, mobile, a real network drop mid-request, and devices without 16 texture units (where `earth.ts` ignores details). The base-imagery thresholds (64 px/° day, 16 px/° night) assume the 16k day tiles and 4k night map are resident.
