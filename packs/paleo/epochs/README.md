# Shared paleo-Earth epochs

One copy of two published paleo-Earth grid series, read on demand by Evo, Homo and
Doomsday. Every frame is an independent published epoch. There is no temporal
interpolation, no invented age, and no modern relief mixed into any level.

| series | frames | source | licence |
| --- | --- | --- | --- |
| `scotese` | 109, 0–540 Ma, every 5 Ma | PALEOMAP PaleoDEMs, Scotese & Wright (2018), [10.5281/zenodo.5460860](https://doi.org/10.5281/zenodo.5460860) | CC BY 4.0 |
| `paleomist` | 33, 0–80 ka BP, every 2,500 years | PaleoMIST, Gowan (2019, updated 2021-04-19), [10.1594/PANGAEA.905800](https://doi.pangaea.de/10.1594/PANGAEA.905800); Gowan et al. (2021), Nat. Commun. 12, 1199 | CC BY 4.0 |

Frames are PALEOMAP and ICESHEET *model* reconstructions, not measurements.
Show the frame's `credit` and `ageNote` wherever a surface is shown.

## Files

`manifest.json` is `{version: 1, frames}`. Each frame:

```
id        "scotese-5" (integer Ma) | "paleomist-20000" (integer years BP)
series    "scotese" | "paleomist"
yearsBP   number (scotese: Ma × 1,000,000, the nominal archive age)
ageNote   string  what the age means and what the data are
credit    string  attribution to display
sourceUrl string  upstream record
license   string  "CC-BY-4.0"
encoding  "i16" | "f32-ice"
levels    [{file, width, height, bytes, sha256}]  ascending width
```

`file` is relative to this directory; `bytes` and `sha256` describe the stored gzip
file. All files are plain gzip, level 9, no name, mtime 0. Read only the level you
need; each is independent and the largest is never required for a preview.

| series | encoding | levels (width × height) | layout after gunzip |
| --- | --- | --- | --- |
| scotese | `i16` | 361×181, 1201×601, 3601×1801 | signed int16 little endian, whole metres, row-major |
| paleomist | `f32-ice` | 361×181, 1441×721 | float32 little endian: plane 0 `paleo_topography` (m), then plane 1 grounded `ice_thickness` (m) |

Node grids, both series: row 0 is north (+90°), the last row is the south pole
(−90°); column 0 is −180°, the last column is +180°. Nodes sit on the lattice, so
both poles and both dateline columns are present
(`scotese` 0.1° / 0.3° / 1°, `paleomist` 0.25° / 1°; `x = -180 + col·step`,
`y = 90 − row·step`).

Reading, any language: gunzip, then for `i16` `value[row·width + col]`; for
`f32-ice` `plane·(width·height) + row·width + col`.

### What each level is

* `scotese` 3601×1801 holds the supplied 6 arc-minute grid unchanged. The two smaller
  levels are exact decimation (every 3rd or 10th row and column from the north-west
  node, edges included) of that grid. Nothing is averaged, so every stored value is
  a supplied whole-metre value.
* `paleomist` 1441×721 is the author's 0.25° grid unchanged. 361×181 is the author's
  separate 1° reconstruction grid (`reconstruction_1_degree.nc`), not decimated
  from the 0.25° grid, so its values can differ slightly.
* `paleo_topography` already accounts for ice, sea-level change and deformation.
  Do not subtract another sea-level or isostatic field. The `paleomist` default is the
  minimal North America MIS 3 scenario.

## Limits worth keeping in view

* The age: `yearsBP` for `scotese` is the nominal age from the member file name.
  For 85 of the 109 frames the NetCDF description gives a different age
  (e.g. `scotese-480` is described as 481.6 Ma, `scotese-5` as 4.0 Ma). Both are in
  `ageNote` and `provenance.json`.
* The Zenodo record describes the PaleoDEMs at 1°×1°. The 0.1° nodes are the supplied
  numbers, not evidence of 0.1° paleo-observation.
* `scotese` coordinates belong to the PALEOMAP reconstruction for that age and are
  not co-registered with modern coordinates or modern overlays. `paleomist` uses
  modern coordinates without plate rotation.
* In all 109 `scotese` frames the +180° column is not a copy of the −180° column
  (largest difference 14,620 m); both are stored as supplied. In `paleomist` the two
  columns are equal in every epoch and level. Pole rows are stored as supplied.
* The `paleomist` ice plane keeps small negative values from the source (down to about
  −26 m on the 0.25° grid). Treat thickness ≤ 0 as no ice at use time.
* `paleomist` stops at 80 ka BP. Nothing here estimates older ages.
* Modern DEM fusion, if a consumer adds it, belongs to a labelled modern-detail layer.

## Provenance and verification

`provenance.json` records source locks (archive sizes and hashes, member hashes),
each frame's internal description and age, value ranges, dateline and pole facts, and
the decoded size and hash of every level with its derivation. The raw archives are
not redistributed; the Scotese ZIP is 207,273,848 bytes, SHA-256
`ab360184d8260a815ef5ed6b8b4e0abdbf99ef5ee8aa87dfd070af323ceb42da`.

```
rtk proxy python -I tools/paleo/epochs/verify.py            # manifest, files, hashes, level consistency
rtk proxy python -I tools/paleo/epochs/verify.py --sources  # every cell against the original archives
rtk proxy python -I tools/paleo/epochs/build.py             # rebuild (needs the raw archives)
```
