// Cut GSHHG 2.3.7 shorelines (high and full resolution) into self-checking gzip tiles for src/fineCoasts.ts.
// Run: rtk proxy bun tools/coasts/build.ts   (inputs in .local/coasts/src, see docs/fine-coasts.md)
// Only source vertices are written (integer micro-degrees, unchanged); polygons are cut into polylines per tile by
// assigning every segment to each tile its longitude/latitude box touches, so no point is invented or moved.
import {createHash} from 'node:crypto'
import {mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, copyFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
import {readGshhg} from './gshhg'
import {encodeTile, LEVELS, MICRO, RIVER_BIT, columnsOf, rowsOf, tileKey, type LevelId, type Piece} from './common'

const ROOT = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const SRC = `${ROOT}.local/coasts/src/`
const OUT = `${ROOT}assets/coasts/`
/** SHA-256 of the inputs as downloaded / extracted (2026-12-17). */
export const INPUTS = {
  'gshhg-bin-2.3.7.zip': '28600e8f7a08645aab43079326df6504212ec5ccb2b4bcf3b5f4f12ed60e82bc',
} as const
const KEEP_LEVELS = new Set([1, 2, 3, 4, 5]) // 6 (Antarctic grounding line) is left out: the ice front (5) is the coast.
const MAX_FILE = 5 * 1024 * 1024
const MAX_TOTAL = 55 * 1024 * 1024

const NOTICE = `Fine shoreline tiles of this site (assets/coasts)

Data: GSHHG - Global Self-consistent, Hierarchical, High-resolution Geography Database, version 2.3.7 (2017-06-15),
by Paul Wessel (University of Hawaii) and Walter H. F. Smith (NOAA). https://www.soest.hawaii.edu/pwessel/gshhg/
Reference: Wessel, P., and W. H. F. Smith (1996), J. Geophys. Res., 101(B4), 8741-8743, doi:10.1029/96JB00104.
Ocean shorelines derive from WVS (World Vector Shoreline), lakes from CIA World Data Bank II, the Antarctic ice front
from Bohlander and Scambos (2007), as the GSHHG README describes.

License: GSHHG is distributed under the GNU Lesser General Public License, version 3 or later. These tiles are a
modified version of it and are distributed under the same license: see LICENSE.TXT (the GSHHG permission notice),
COPYING.LESSERv3 (LGPL-3.0) and COPYINGv3 (GPL-3.0, which the LGPL builds on). Provided "as is", without warranty.

Modifications (2026-12-17): the gshhs_h.b and gshhs_f.b polygons were cut into per-tile polylines (8 degree tiles for
high, 2 degree tiles for full resolution); each segment is kept in every tile its longitude/latitude box touches;
longitudes were normalised to [-180, 180]; GSHHG level 6 (Antarctic grounding line) was left out. Vertices are the
unchanged integer micro-degrees of the source. Format and per-file SHA-256 values: manifest.json and {h,f}/index.json.

Corresponding source: the unmodified archive https://www.soest.hawaii.edu/pwessel/gshhg/gshhg-bin-2.3.7.zip
(SHA-256 28600e8f7a08645aab43079326df6504212ec5ccb2b4bcf3b5f4f12ed60e82bc) and the build tool in tools/coasts of this
site's source repository; docs/fine-coasts.md gives the exact steps.
`
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const levels = (process.argv[2]?.split(',') ?? ['h', 'f']) as LevelId[]

function checkInputs() {
  const zip = `${SRC}gshhg-bin-2.3.7.zip`
  if (!existsSync(zip)) throw Error(`Missing ${zip}; see docs/fine-coasts.md`)
  const got = sha256(readFileSync(zip))
  if (got !== INPUTS['gshhg-bin-2.3.7.zip']) throw Error(`gshhg-bin-2.3.7.zip SHA-256 ${got} differs from the pinned value`)
}

interface Run {cls: number; id: number; points: number[]; firstSeg: number; lastSeg: number}

function cut(level: LevelId) {
  const spec = LEVELS[level], size = spec.tileDegrees * MICRO, cols = columnsOf(spec.tileDegrees), rows = rowsOf(spec.tileDegrees)
  const tiles = new Map<number, Piece[]>()
  const stats = {polygons: 0, sourcePoints: 0, seamSegments: 0, skippedLevel6: 0}
  const W = 360 * MICRO
  for (const poly of readGshhg(`${SRC}bin/${spec.file}`)) {
    if (!KEEP_LEVELS.has(poly.level)) { stats.skippedLevel6++; continue }
    stats.polygons++
    const n = poly.points.length / 2
    stats.sourcePoints += n
    // Longitudes as stored run 0..360 (Antarctica -180..180); normalise to [-180, 180] without changing the value mod 360.
    const xs = new Int32Array(n), ys = new Int32Array(n)
    for (let i = 0; i < n; i++) { let x = poly.points[2 * i]; if (x > 180 * MICRO) x -= W; xs[i] = x; ys[i] = poly.points[2 * i + 1] }
    const cls = poly.level | (poly.river ? RIVER_BIT : 0)
    const open = new Map<number, Run>(), done: [number, Run][] = []
    for (let s = 0; s + 1 < n; s++) {
      const x0 = xs[s], y0 = ys[s]
      let x1 = xs[s + 1]; const y1 = ys[s + 1]
      // Artificial seam of the Antarctic polygons along the antimeridian: both ends on ±180°.
      if (Math.abs(x0) === 180 * MICRO && Math.abs(x1) === 180 * MICRO) { stats.seamSegments++; continue }
      if (x1 - x0 > W / 2) x1 -= W; else if (x0 - x1 > W / 2) x1 += W
      const lo = Math.min(x0, x1) + 180 * MICRO, hi = Math.max(x0, x1) + 180 * MICRO
      const c0 = Math.floor(lo / size), c1 = Math.max(c0, Math.ceil(hi / size) - 1)
      const top = 90 * MICRO - Math.max(y0, y1), bottom = 90 * MICRO - Math.min(y0, y1)
      const r0 = Math.min(rows - 1, Math.floor(top / size)), r1 = Math.min(rows - 1, Math.max(r0, Math.ceil(bottom / size) - 1))
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const key = r * cols + (((c % cols) + cols) % cols)
        const run = open.get(key)
        if (run && run.lastSeg === s - 1) { run.points.push(xs[s + 1], ys[s + 1]); run.lastSeg = s; continue }
        if (run) done.push([key, run])
        open.set(key, {cls, id: poly.id, points: [x0, y0, xs[s + 1], ys[s + 1]], firstSeg: s, lastSeg: s})
      }
    }
    for (const entry of open) done.push(entry)
    // A closed ring that leaves and re-enters a tile: join the run that ends the ring with the one that starts it.
    const byTile = new Map<number, Run[]>()
    for (const [key, run] of done) (byTile.get(key) ?? byTile.set(key, []).get(key)!).push(run)
    for (const [key, runs] of byTile) {
      const first = runs.find(r => r.firstSeg === 0), last = runs.find(r => r.lastSeg === n - 2)
      if (first && last && first !== last) { last.points.push(...first.points.slice(2)); runs.splice(runs.indexOf(first), 1) }
      const list = tiles.get(key) ?? tiles.set(key, []).get(key)!
      for (const run of runs) list.push({cls: run.cls, id: run.id, points: run.points})
    }
  }
  return {tiles, stats, cols}
}

function build() {
  checkInputs()
  const manifest: Record<string, unknown> = {
    format: 'orbcraft-coast-tiles',
    formatVersion: 1,
    title: 'GSHHG 2.3.7 shorelines (ocean, Antarctic ice front, lakes, islands in lakes, ponds), cut into tiles',
    source: {
      name: 'GSHHG — Global Self-consistent, Hierarchical, High-resolution Geography Database, version 2.3.7 (2017-06-15)',
      authors: 'Paul Wessel (University of Hawaii) and Walter H. F. Smith (NOAA)',
      url: 'https://www.soest.hawaii.edu/pwessel/gshhg/',
      archive: 'https://www.soest.hawaii.edu/pwessel/gshhg/gshhg-bin-2.3.7.zip',
      archiveSha256: INPUTS['gshhg-bin-2.3.7.zip'],
      reference: 'Wessel, P., and W. H. F. Smith (1996), A global, self-consistent, hierarchical, high-resolution shoreline database, J. Geophys. Res., 101(B4), 8741-8743, doi:10.1029/96JB00104',
      license: 'LGPL-3.0-or-later (LICENSE.TXT and COPYING.LESSERv3 of the archive, copied here with the GPL-3.0 text it builds on)',
    },
    modifications: 'Polygons cut into per-tile polylines (each segment kept in every tile its longitude/latitude box touches); longitudes normalised to [-180, 180]; GSHHG level 6 (Antarctic grounding line) and the artificial antimeridian seam segments of the Antarctic polygons omitted. Vertex coordinates are unchanged integer micro-degrees.',
    coordinates: 'WGS84 longitude/latitude, integer micro-degrees (1e-6 degree), east and north positive',
    encoding: {
      container: 'gzip (RFC 1952), one stream per file; the file may also arrive already decoded',
      payload: 'magic "OCCT" (u32 LE 0x5443434f), u8 version, u8 level char, u16 col, u16 row, u16 tile degrees, u32 pieces, u32 points, u32 reserved; per piece u8 class (GSHHG level, +16 river-lake), varint polygon id, varint point count; then zigzag LEB128 longitude deltas of every point, then latitude deltas, starting from the tile north-west corner',
      check: 'each tile entry pins gzip bytes, payload bytes and payload SHA-256; each level index file is pinned by its SHA-256 here',
    },
    classes: {1: 'ocean shoreline (WVS)', 2: 'lake (WDBII)', 18: 'river-lake (WDBII)', 3: 'island in lake', 4: 'pond in island in lake', 5: 'Antarctic ice front (Bohlander and Scambos 2007)'},
    tileOrigin: 'col 0 starts at 180°W, row 0 at 90°N; col grows east, row grows south',
    levels: {} as Record<string, unknown>,
  }
  const previous = existsSync(`${OUT}manifest.json`) ? JSON.parse(readFileSync(`${OUT}manifest.json`, 'utf8')) : undefined
  let total = 0
  for (const level of ['h', 'f'] as LevelId[]) {
    if (!levels.includes(level)) { if (previous?.levels?.[level]) (manifest.levels as Record<string, unknown>)[level] = previous.levels[level]; continue }
    const spec = LEVELS[level]
    const {tiles, stats, cols} = cut(level)
    rmSync(`${OUT}${level}`, {recursive: true, force: true}); mkdirSync(`${OUT}${level}`, {recursive: true})
    const index: Record<string, [number, number, string, number]> = {}
    let bytes = 0, maxFile = 0, points = 0, maxPoints = 0, pieces = 0
    for (const key of [...tiles.keys()].sort((a, b) => a - b)) {
      const col = key % cols, row = Math.floor(key / cols), list = tiles.get(key)!
      const payload = encodeTile(level, col, row, list)
      const gz = gzipSync(payload, {level: 9, memLevel: 9})
      if (gz.length >= MAX_FILE) throw Error(`${level}/${tileKey(col, row)} is ${gz.length} bytes`)
      writeFileSync(`${OUT}${level}/${tileKey(col, row)}.bin.gz`, gz)
      const n = list.reduce((s, p) => s + p.points.length / 2, 0)
      index[tileKey(col, row)] = [gz.length, payload.length, sha256(payload), n]
      bytes += gz.length; maxFile = Math.max(maxFile, gz.length); points += n; maxPoints = Math.max(maxPoints, n); pieces += list.length
    }
    const indexBytes = Buffer.from(JSON.stringify({level, tiles: index}))
    writeFileSync(`${OUT}${level}/index.json`, indexBytes)
    bytes += indexBytes.length
    total += bytes
    ;(manifest.levels as Record<string, unknown>)[level] = {
      sourceFile: spec.file, resolution: level === 'f' ? 'full' : 'high', tileDegrees: spec.tileDegrees,
      tileTemplate: `${level}/{col}-{row}.bin.gz`, index: `${level}/index.json`, indexBytes: indexBytes.length, indexSha256: sha256(indexBytes),
      tiles: Object.keys(index).length, bytes, maxTileBytes: maxFile, points, maxTilePoints: maxPoints, pieces, ...stats,
    }
    console.log(level, (manifest.levels as Record<string, unknown>)[level])
  }
  for (const f of ['LICENSE.TXT', 'COPYING.LESSERv3']) copyFileSync(`${SRC}bin/${f}`, `${OUT}${f}`)
  if (!existsSync(`${SRC}COPYINGv3`)) throw Error('Missing .local/coasts/src/COPYINGv3 (GPL-3.0 text, see docs/fine-coasts.md)')
  copyFileSync(`${SRC}COPYINGv3`, `${OUT}COPYINGv3`)
  writeFileSync(`${OUT}README.txt`, NOTICE)
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 1) + '\n')
  writeFileSync(`${OUT}manifest.json`, manifestBytes)
  if (total > MAX_TOTAL) throw Error(`Output ${total} bytes exceeds ${MAX_TOTAL}`)
  console.log({totalTileAndIndexBytes: total})
}

build()
