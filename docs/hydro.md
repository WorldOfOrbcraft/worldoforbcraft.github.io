# Static sea-water connectivity (hydro)

`assets/hydro/` stores two values for every cell of NOAA's full-resolution ETOPO 2022 60-arc-second ice-surface grid (21 600 × 10 800). There is no resampling.

- **heightM**: the elevation in metres.
- **spillM**: the lowest uniform sea level at which the cell is under water and joined to the open ocean through cells that are all under water.

At sea level L, a cell is open ocean exactly when `spillM <= L`. Closed basins below sea level, such as the Caspian, Dead Sea, Qattara and Death Valley, carry the level of their lowest outlet, so they are outside the ocean mask at L = 0. They can still contain lakes. The assets are static data. They contain no rendering choices.

## Files and encoding

| File | Grid | Payload after gunzip |
| --- | --- | --- |
| `manifest.json` | — | Format, provenance and checksums |
| `overview.bin.gz` | 2160 × 1080 (600″) | 9 331 200 bytes |
| `{col}-{row}.bin.gz` | 432 × 432 tiles, 50 columns × 25 rows | 746 496 bytes each |
| `SHA256SUMS` | — | SHA-256 of every gzip file |

Each gzip file decompresses to two consecutive Int16 little-endian planes, heightM first and then spillExcessM. Add the two planes to recover spillM. The manifest also identifies older absolute packs. Each plane is row-major, rows north to south and columns west to east. Tile `0-0` is the north-west corner, `col` grows east and `row` grows south. Tile (col, row) covers grid columns `432·col … 432·col+431` and rows `432·row … 432·row+431`.

Samples are taken at cell centres. Column x and row y sit at lon = -180 + (x + 0.5)/60 and lat = 90 - (y + 0.5)/60 in degrees. There are no duplicate antimeridian columns or extra polar rows. The overview uses the same convention with a 1/6° cell.

| Value | Meaning |
| --- | --- |
| -32768 | Missing data in either plane (the source has none) |
| 32767 | spillM of a cell that no ocean path reaches (none occur) |

Heights are NOAA's Float32 values rounded half to even to whole metres, so the maximum quantization error is 0.5 m. Heights and sea levels share the EGM2008 geoid as vertical datum. The horizontal datum is WGS 84. Each overview cell holds the lower median (order statistic 50 of 100) of its 10 × 10 block, computed separately for each plane. This keeps `spillM >= heightM`.

## How spillM is computed

`spillM` is the minimax-path transform from the ocean seeds: the minimum, over four-connected paths from a seed to the cell, of the largest heightM on the path. Orbcraft's shared solver `spillLevelsI16` in `src/terrain/spill.ts` computes it exactly in one bucket-queue pass. The manifest records the solver's SHA-256 and the Orbcraft commit.

- **Neighbours.** Each cell connects to four neighbours. Columns wrap at ±180°. Each cell of the first and last row also joins the cell 180° of longitude away in the same row, the step across the pole. Diagonal-only channels do not connect.
- **Seeds.** Five abyssal anchors, all deeper than -4100 m, serve as seeds: the central Pacific, the Sargasso abyssal plain, the central Indian basin, the Weddell–Enderby abyss and the Arctic near the North Pole. Every cell joined to an anchor through terrain at or below -1000 m (`seedComponentMaxM`) is open ocean with `spillM = heightM`. This rule changes no result above -1000 m. The Arctic needs its own anchor because the Nordic Seas and Arctic join the Atlantic only at -829 m on this grid, over the Greenland–Scotland Ridge (Faroe Bank Channel, about -840 m in the literature).

## Provenance

- **Source.** NOAA NCEI ETOPO 2022 v1, 60″ surface GeoTIFF (`.local/elevation/noaa-surface.tif`), CC0-1.0, <https://doi.org/10.25921/fd45-gt74>. SHA-256 `9d27d4b8ea8e76977e2988bca667d7c8fa68b927355feffcddd6b4875a7fd08e`, 465 969 062 bytes. NOAA states the data are not for navigation.
- **Header checks.** Before decoding, the build checks Float32 samples, deflate compression with the floating-point predictor, 256 px tiles, a 1/60° pixel scale, the tie point (-180°, 90°) and the nodata value -99999. Only the full-resolution image is read.
- **Source values.** Heights range from -10 752 to 8 157 m. The 60″ cell averages Everest down to 8 157 m.
- **Payload checksums.** `manifest.json` records the SHA-256 of the decompressed tiles concatenated in row-major tile order (`tilesPayloadSha256`) and of the overview payload. Those hashes do not depend on the zlib build. The gzip bytes are deterministic for a given zlib.

## Rebuild and verify

```sh
bun tools/hydro/build.ts --replace     # source .local/elevation/noaa-surface.tif → assets/hydro
bun tools/hydro/verify.ts              # exits 1 on any failure; report in .local/hydro/
```

`build.ts` imports the solver from `../orbcraft/src/terrain/spill.ts`. Use `--orbcraft <path>` to point it at another checkout.

Measured on 2026-12-17 with Bun 1.4.4 on Windows:

| Step | Time |
| --- | --- |
| Decode | 6–8 s |
| Solve | 18–24 s |
| Overview and tiles (gzip level 9, 12 in flight) | about 10 s |

The build's peak RSS was 2.26 GiB. Two builds produced identical files. `verify.ts` takes about 2.5 min at a peak below 3 GiB.

`verify.ts` makes these checks:

1. Checksums, payload sizes and payload hashes.
2. Every height equals a fresh decode of the source, with 0 differences.
3. An independent check of the decoder: area-weighted means of the heights reproduce 3000 cells of the rasterio-built `assets/elevation` tiles to within 0.944 m, where quantization allows 1 m.
4. `spillM >= heightM` everywhere. Every non-seed cell satisfies `spill = max(height, min neighbour spill)`.
5. An independent BFS flood fill from the anchors, with pole crossing, at 12 sea levels from -1000 to +120 m. It agrees with `spillM <= L` in every cell, with 0 mismatches at each level.
6. Overview dimensions, payload hash and 5000 recomputed block medians.

| Sea level | Open ocean (sphere area) | Enclosed below that level, dry |
| --- | --- | --- |
| -130 m (glacial lowstand) | 66.39 % | 735 001 km² |
| -60 m | 68.00 % | 1 263 902 km² |
| 0 m | 70.65 % | 1 459 842 km² |
| +10 m | 71.28 % | 1 660 522 km² |
| +70 m (all ice melted, static) | 74.05 % | 719 401 km² |

## Reference samples

Each sample gives the cell heightM / spillM in metres.

**Closed depressions** (lowest cell of a box; all stay dry at 0 m):

| Basin | heightM / spillM |
| --- | --- |
| Dead Sea | -427 / +64 |
| Caspian Sea floor | -1046 / +54 |
| Qattara | -129 / +65 |
| Death Valley | -86 / +603 |
| Turpan | -154 / +1179 |
| Lake Eyre | -16 / +87 |
| Lake Assal | -195 / +2 |
| Danakil | -125 / +15 |
| Chott Melrhir | -30 / +45 |
| Salton Trough | -72 / +11 |
| Karagiye | -131 / +54 |

**Gateways** (interior cell of the sea behind them):

| Sea | Gateway | heightM / spillM | Literature sill |
| --- | --- | --- | --- |
| Mediterranean | Gibraltar | -2790 / -283 | Camarinal, about -284 m |
| Red Sea | Bab-el-Mandeb | -704 / -134 | Hanish, about -137 m |
| Baltic | Danish straits | -107 / -18 | Darss, about -18 m |
| Sea of Japan | Tsushima and others | -1424 / -135 | about -130 m |
| Sea of Marmara | Dardanelles | -1233 / -16 | — |
| Arctic | Greenland–Scotland Ridge | — / -829 | Faroe Bank Channel, about -840 m |

Lake Superior's floor is 25 / 187, and its outlet is about 183 m.

**Open ocean and the dateline.** These cells all have `spillM = heightM`:

| Cell | heightM |
| --- | --- |
| Challenger Deep | -10 541 |
| North Pole | -4186 |
| Bering Sea at 179.99°E | -3798 |
| Bering Sea at 179.99°W | -3795 |

## Limits

- **Sub-cell straits.** A strait narrower than a 1.85 km cell is closed. The Bosporus (0.7–3.7 km wide) does not resolve, so the Black Sea floor reads -2197 / **+54**, and the Black Sea counts as a closed basin until sea level rises 54 m. An authored gateway list, kept separate from the scientific data, would be the place to open such straits.
- **Dikes and levees.** Structures this narrow are absent from the 60″ DEM. Dutch polders such as the Haarlemmermeer (-4 / -2) and the Zuidplas (-6 / -2) read as open sea at 0 m.
- **Static model.** The data model no tides, surges, isostasy, glacial loading or ice-sheet change. Heights are the ice surface, and spill levels are a uniform level on the geoid.
- **Size.** The published excess pack uses 297.7 MB. Both encodings passed the independent flood-fill comparison at all 12 test levels. Pass `--spill-plane absolute` to reproduce the 536.6 MB absolute pack.
