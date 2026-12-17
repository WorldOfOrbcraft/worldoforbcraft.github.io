# Earth detail layers in the WebGL 2 renderer

`createEarth(...).render(view, forces, overview?, details?)` takes an optional fourth argument. The caller loads and schedules every piece of data. The renderer keeps GPU copies of what it is given and draws them in the same full-screen pass as the base layers. Code lives in `src/earthDetail.ts` (textures, validation, CPU references), `src/earthDetailShader.ts` (GLSL) and `src/earthShader.ts` / `src/earth.ts` (wiring). Tests are in `tests/earth-detail.test.ts`. The browser harness is in `.local/earth-detail/`.

```ts
export interface EarthDetails {
  hydro?: HydroWindow      // whole-globe overview, 2160 × 1080 at 600″ (hydro.overview)
  regional?: HydroWindow   // a 60″ window of the same format (hydro.window(...))
  fine?: {bounds, width, height, values: Float32Array}   // metres, NaN = missing (fineElevation, ≤ 3°)
  day?: {bounds, image: HTMLCanvasElement}               // fineImage 'day' (≤ 16°)
  night?: {bounds, image: HTMLCanvasElement}             // fineImage 'night'
  basin?: {bounds, width, height, zones: Uint8Array, levels: readonly [number, number]}
}
```

## Conventions

- **Grids.** All grids use body-fixed longitude (east positive) and latitude (north positive), in degrees. `bounds` holds the edges `[west, south, east, north]`, and `east` may exceed 180 so a window can cross the antimeridian. Rows run north to south. Samples sit at cell centres: cell (i, j) is at `west + (i + .5)·Δlon`, `north − (j + .5)·Δlat`. This matches `HydroWindow`, `createReliefWindow` and `imageWindow`.
- **Datum.** Heights and levels are in metres on one vertical datum (EGM2008, the same as `assets/hydro`).
- **Identity caching.** Each layer is uploaded once per identity: the window object and its arrays, or the canvas, and its size and bounds. To redraw without uploading, pass the same objects every frame. A changed basin `levels` value is only a uniform. A layer that is left out is deleted at once, so an intermittent caller pays for a re-upload. Pass `hydro` on every frame.
- **Inputs are never written.** Hydro planes are interleaved into a copy. In the fine-DEM copy, NaN is replaced by −1e30.
- **Missing data falls back.** At each point the renderer uses the fine DEM, then the regional window, then the hydro overview, then the old 1024 × 512 `overview`. A point whose four interpolation cells are not all valid drops to the next layer. The fine window feathers into the coarser layer over 8 of its cells, and the regional window over 4. Imagery windows feather over 3 % of their size and only count where they resolve finer than the base imagery now shown.

## GPU formats and units

| Unit | Layer | Format | Notes |
| --- | --- | --- | --- |
| 11 | hydro overview | RG16I (height, spill), NEAREST | exact source integers; columns wrap at ±180° |
| 12 | regional 60″ | RG16I | exact |
| 13 | fine DEM | R32F, NEAREST | interpolated in the shader; R32F is never filtered, so no `OES_texture_float_linear` is needed |
| 14 | day and night imagery | RGBA8 `TEXTURE_2D_ARRAY`, 2 layers, mipmapped, premultiplied | one unit for both |
| 15 | basin zones | R8UI | 0, 1, 2; anything else counts as 0 |

Units 0–10 belong to the base renderer, so the total is 16, the WebGL 2 minimum. If `MAX_TEXTURE_IMAGE_UNITS` or `MAX_COMBINED_TEXTURE_IMAGE_UNITS` is below 16, or the detail variant fails to link, the plain shader is used and details are ignored. `detailStats().supported` is then false. A layer larger than `MAX_TEXTURE_SIZE` is refused with a reason in `detailStats().rejected`; the 2160-wide overview is refused on 2048-limit devices. Bad shapes or bounds are refused the same way, with one console warning per reason. Stand-in 1 × 1 textures keep every integer sampler type-complete.

Positions are computed relative to the view centre. Window edges are subtracted from the centre in float64 on the CPU, and the shader derives small-angle offsets from the view-centre frame. This keeps float32 work at centimetres near the view at any zoom.

Resident memory for a typical close-up is 21.2 MB: hydro 9.3 MB, regional 0.35 MB, fine 1024 × 768 3.1 MB, and day/night 1024 × 768 × 2 with mips 8.4 MB. Nothing global and large is held beyond the 9.3 MB overview.

## Sea, basins and relief

- **Ocean rule.** With hydro present, a point is open sea at level L when two things hold. First, the bilinear blend of `spill <= L` over the four surrounding cells of the finest hydro grid must be at least one half (`seaShare`, mirrored by `oceanWet` in TS). Second, the best height there (fine DEM if present) must be at or below L, anti-aliased over one pixel's height change. Missing or unreached spill never connects.
  - Closed depressions stay dry until L reaches their sill. Measured: Qattara (−129 / +65) is dry at +64 and floods at +65; the Dead Sea (spill +64) floods at +64. The old ETOPO-only rule never flooded Qattara.
  - Coast gaps narrower than one 60″ cell are closed, as in the data (see `docs/hydro.md`).
- **The 60″ connectivity limit.** The fine DEM refines where the shoreline falls, but not whether ground is connected. Ground below L within about half a 60″ cell (≈ 0.9 km) of a connected cell is wet, even if a sub-60″ ridge actually closes it off. Ground farther from the sea is decided by the 60″ grid alone, so low inland ground is never flooded just for being low. With only the 600″ overview the same limit is about 9 km. In practice, pass `regional` whenever `fine` is passed. Where connected and closed 60″ cells meet across low ground, the contour runs straight between their centres.
- **Natural appearance.** Only a change of state is painted: land newly under water, or seabed newly bare, relative to the same rule at 0 m. At L = 0, adding hydro or fine data changed 0.00 % of pixels in the Netherlands and 0.06 % on the globe (> 12/255 threshold). Present-day Blue Marble and Landsat coasts stay as photographed.
  - Polders the 60″ data reads as open sea (e.g. Haarlemmermeer, spill −2) stay land-coloured. They only change appearance when L drops below their spill.
  - When the sea falls below a gateway (the Mediterranean below −283 m), the cut-off sea reads as exposed seabed. The uniform-level model says it is no longer ocean. Use a basin zone for a local level instead.
- **Basin zones.** The palette is for display, not a hydrological model.
  - In zone 1 or 2, ground floods by height against `levels[0]` or `levels[1]`, and the ocean rule is ignored there. Water already present in the imagery and still below the level is tinted by depth: turquoise shallows within a few metres, dark blue past 40 m.
  - Land newly under the level gets the full tint. Bed newly above it turns into a white salt crust within 3–15 m of the waterline, then pale sediment that darkens slightly up to 80 m above it, with low noise.
  - Caspian zones built from the regional window: 248 683 cells, view at zoom 7.2. Classifier shares for water / salt / sediment at levels −28, −35, −50 and −80 m:

    | Level | Water | Salt | Sediment |
    | --- | --- | --- | --- |
    | −28 m | 62 % | 2 % | 28 % |
    | −35 m | 36 % | 21 % | 29 % |
    | −50 m | 25 % | 8 % | 52 % |
    | −80 m | 16 % | 4 % | 63 % |
- **Hillshade.** The renderer shades with the finest level whose four taps hold data, using central differences over max(cell, source spacing, one pixel).
  - Fine windows upsampled from their source repeat values. `repeatSpacing` measures the repeat once per upload so the repeats do not draw as terraces.
  - Vertical exaggeration is `clamp(1 + .7·log2(cell / 100 m), 1, 7)`: 1 for the 30 m DEM, ≈ 3.9 at 60″, and 7 for the old 39 km overview, which matches the previous constant. Relief mode doubles it.
  - Lighting follows the dynamic sun, unchanged. Moving the sun changed 87 % of pixels in the Alps close-up.
- **Relief mode.** With hydro or a basin, relief mode colours water from the connectivity, not from the sign of height − L, so a dry depression below sea level is drawn as land.

## Measured (2026-12-17, `.local/earth-detail`, 960 × 720 CSS px, DPR 1)

The setup is headless Chromium on ANGLE D3D11 with an RTX 5070 Ti, and ANGLE SwiftShader as the software path. Frame time is wall time per `render` plus a 1-pixel `readPixels`, averaged over 40 frames. "Uploads during" counts texture uploads across those frames.

| View | GPU ms/frame | SwiftShader ms/frame | Uploads during |
| --- | --- | --- | --- |
| Globe zoom 2.2, no details / hydro | 0.31 / 0.46 | 132–136 / 187 | 0 |
| Qattara zoom 8.5, hydro + regional | 0.43 | — | 0 |
| Caspian zoom 7.2, regional + basin | 0.36 | see below | 0 |
| Alps zoom 11.3: plain / hydro + regional / + fine + day | 0.35 / 0.39 / 0.46 | — | 0 |
| Matterhorn zoom 13.5, fine | 0.41 | — | 0 |
| Equal Earth / Mercator / orthographic zoom 8, regional | 0.43 / 0.44 / 0.44 | 184–223 over two runs | 0 |

The software path costs about 40 % more with details on. The GPU numbers are at the noise floor of this measurement.

Pixel evidence, as the share of pixels changed by more than 12/255:

- **Alps, zoom 11.3.** The 60″ hydro hillshade against the old ETOPO 1024 changed 89.7 %. The fine 1″ DEM against 60″ changed 69.7 % (mean 17/255). Landsat 61 m imagery on top changed 92.9 %.
- **Matterhorn, zoom 13.5.** Fine against plain changed 76.8 %. 16.5 % of adjacent pixels are identical, so there are no float plateaus.
- **Netherlands, zoom 11.** Against hydro alone, the fine DEM changes the +3 m flood on 16.0 % of pixels and the +6 m flood on 16.6 %.
- **Antimeridian.** A window from 179.6° to 180.4° at zoom 10.5 shows a mean colour step of 1.59 across the dateline column against 1.16 nearby, so there is no seam.
- **Consistency.** SwiftShader reproduces the GPU class counts to within 0.1 %.
- **Context loss.** After `WEBGL_lose_context`, all detail textures are dropped (0 bytes). After restore they upload again (2 uploads) and the frame matches the one before the loss exactly (0 % changed, `getError` 0).
- **Dispose.** Dispose releases everything.

Live fetch times in this harness were: fine DEM 0.6° × 0.45° at 1024 × 768, 8–14 s; Netherlands 0.7° × 0.5°, 17–23 s.

Reproduce with:

```sh
rtk bun build .local/earth-detail/page.ts --outdir .local/earth-detail/dist --target browser
rtk proxy node .local/earth-detail/run.mjs gpu            # or swiftshader; scenario names select a subset
```

## Limits

- **60″ connectivity** as above. Straits narrower than a cell are closed, and dikes are absent (see `docs/hydro.md`). The fine DEM never opens or closes a gap.
- **Fine DEM terraces.** The repeat spacing is one estimate per window, a run-weighted mean. A window mixing 1″ land with 15″ ETOPO sea uses something close to the land spacing, so the bathymetry hillshade inside it can still show 15″ steps in relief mode. Requesting no more cells than the source has avoids this.
- **Fine day imagery** comes from `fineImage.ts`, which marks near-white JPEG pixels (≥ 250) as no data. Bright snow therefore shows speckled holes in the Landsat layer (Alps close-up), where the base imagery shows through. The fix belongs in the no-data rule of the image source, not in the renderer.
- **Fine night lights** replace the base lights inside their window, and transparency there means no lights. The base layer's dim ground term is kept.
- **Basin palette** is illustrative. It does not model evaporation, salinity or the actual sequence in which lake beds dry out.
- **Fallback tests.** The plain-shader fallback and the 16-unit check are covered by unit tests with a fake WebGL. They were not seen failing on a real device.
