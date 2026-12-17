// Check assets/coasts against the GSHHG source: pinned hashes and sizes, decodable tiles, and that the tiles hold
// exactly the source segments (every kept source segment in at least one tile, no segment that is not in the source,
// vertices bit-identical), plus the output limits. Run: rtk proxy bun tools/coasts/verify.ts
import {createHash} from 'node:crypto'
import {readFileSync, readdirSync, statSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {readGshhg} from './gshhg'
import {decodeTile, tilesFor, LEVELS, MICRO, tileKey, type DecodedTile, type LevelId} from './common'

const ROOT = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const OUT = `${ROOT}assets/coasts/`
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const manifest = JSON.parse(readFileSync(`${OUT}manifest.json`, 'utf8'))
const fail = (why: string): never => { throw Error(why) }

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => statSync(dir + name).isDirectory() ? walk(`${dir}${name}/`) : [dir + name])
}
const files = walk(OUT)
const total = files.reduce((s, f) => s + statSync(f).size, 0), largest = Math.max(...files.map(f => statSync(f).size))
if (total > 55 * 1024 * 1024) fail(`assets/coasts holds ${total} bytes`)
if (largest >= 5 * 1024 * 1024) fail(`a file holds ${largest} bytes`)
console.log({files: files.length, totalBytes: total, totalMiB: +(total / 1048576).toFixed(2), largestFileBytes: largest})

for (const level of (process.argv[2]?.split(',') ?? ['h', 'f']) as LevelId[]) {
  const spec = manifest.levels[level]
  const indexBytes = readFileSync(`${OUT}${spec.index}`)
  if (indexBytes.length !== spec.indexBytes || sha256(indexBytes) !== spec.indexSha256) fail(`${level} index hash/size`)
  const index: Record<string, [number, number, string, number]> = JSON.parse(indexBytes.toString('utf8')).tiles
  const onDisk = readdirSync(`${OUT}${level}`).filter(f => f.endsWith('.bin.gz')).map(f => f.slice(0, -7))
  if (onDisk.length !== Object.keys(index).length || onDisk.some(k => !index[k])) fail(`${level}: tiles on disk differ from the index`)
  const tiles = new Map<string, DecodedTile>()
  for (const [key, [gzBytes, payloadBytes, sha, points]] of Object.entries(index)) {
    const gz = readFileSync(`${OUT}${level}/${key}.bin.gz`)
    if (gz.length !== gzBytes) fail(`${level}/${key} gzip size`)
    const payload = gunzipSync(gz)
    if (payload.length !== payloadBytes || sha256(payload) !== sha) fail(`${level}/${key} payload hash/size`)
    const [col, row] = key.split('-').map(Number)
    const tile = decodeTile(payload, {level, col, row})
    if (tile.points.length / 2 !== points) fail(`${level}/${key} point count`)
    tiles.set(key, tile)
  }
  // Pieces grouped by polygon, then checked against the source polygon one at a time.
  const byPolygon = new Map<number, {tile: DecodedTile; piece: number}[]>()
  for (const tile of tiles.values()) for (let p = 0; p < tile.ids.length; p++) (byPolygon.get(tile.ids[p]) ?? byPolygon.set(tile.ids[p], []).get(tile.ids[p])!).push({tile, piece: p})
  let segments = 0, covered = 0, foreign = 0, misplaced = 0, polygons = 0, seam = 0
  const size = LEVELS[level].tileDegrees * MICRO
  for (const poly of readGshhg(`${ROOT}.local/coasts/src/bin/${LEVELS[level].file}`)) {
    if (poly.level === 6) { if (byPolygon.has(poly.id)) fail(`level 6 polygon ${poly.id} in tiles`); continue }
    polygons++
    const n = poly.points.length / 2
    const xs = new Int32Array(n), ys = new Int32Array(n)
    for (let i = 0; i < n; i++) { let x = poly.points[2 * i]; if (x > 180 * MICRO) x -= 360 * MICRO; xs[i] = x; ys[i] = poly.points[2 * i + 1] }
    const at = new Map<string, number[]>()
    for (let i = 0; i < n; i++) { const k = `${xs[i]},${ys[i]}`; (at.get(k) ?? at.set(k, []).get(k)!).push(i) }
    const closed = xs[0] === xs[n - 1] && ys[0] === ys[n - 1]
    const ring = (i: number) => closed ? i % (n - 1) : i
    const hit = new Uint8Array(n - 1)
    for (const {tile, piece} of byPolygon.get(poly.id) ?? []) {
      const s = tile.starts[piece] * 2, m = tile.counts[piece]
      if ((tile.classes[piece] & 15) !== poly.level) fail(`class of polygon ${poly.id}`)
      // The piece must follow the ring from one of the positions of its first vertex.
      let matched = -1
      for (const start of at.get(`${tile.points[s]},${tile.points[s + 1]}`) ?? []) {
        let ok = true
        for (let j = 1; j < m && ok; j++) { const i = ring(start + j); ok = i < n && xs[i] === tile.points[s + 2 * j] && ys[i] === tile.points[s + 2 * j + 1] }
        if (ok) { matched = start; break }
      }
      if (matched < 0) { foreign += m - 1; console.log('foreign piece of polygon', poly.id, 'closed', closed, 'points', m); continue }
      for (let j = 0; j + 1 < m; j++) {
        const i = ring(matched + j)
        hit[i] = 1
        // Each segment must touch its tile (its longitude/latitude box overlaps the tile, with wrap).
        const x0 = xs[i], x1 = xs[i + 1] + (xs[i + 1] - xs[i] > 180 * MICRO ? -360 * MICRO : xs[i] - xs[i + 1] > 180 * MICRO ? 360 * MICRO : 0)
        const west = -180 * MICRO + tile.col * size, north = 90 * MICRO - tile.row * size
        const lo = Math.min(x0, x1), hi = Math.max(x0, x1)
        const lonOk = [-360, 0, 360].some(k => hi + k * MICRO >= west && lo + k * MICRO <= west + size)
        const latOk = Math.max(ys[i], ys[i + 1]) >= north - size && Math.min(ys[i], ys[i + 1]) <= north
        if (!lonOk || !latOk) misplaced++
      }
    }
    for (let i = 0; i + 1 < n; i++) {
      if (Math.abs(xs[i]) === 180 * MICRO && Math.abs(xs[i + 1]) === 180 * MICRO) { seam++; continue }
      segments++; if (hit[i]) covered++
    }
  }
  // Worst windows: the largest point count over every 3x3 block of tiles (the most one request can load).
  let worst = 0, worstAt = ''
  const cols = 360 / LEVELS[level].tileDegrees, rows = 180 / LEVELS[level].tileDegrees
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const deg = LEVELS[level].tileDegrees, b = [-180 + c * deg + 0.01, 90 - (r + 3) * deg + 0.01, -180 + (c + 3) * deg - 0.01, 90 - r * deg - 0.01] as const
    let sum = 0
    for (const t of tilesFor(b, deg)) sum += tiles.get(tileKey(t.col, t.row))?.points.length ?? 0
    if (sum / 2 > worst) { worst = sum / 2; worstAt = b.map(v => v.toFixed(2)).join(',') }
  }
  const result = {level, tiles: tiles.size, polygons, segments, covered, missing: segments - covered, foreign, misplaced, seam, worst3x3Points: worst, worstAt}
  console.log(result)
  if (covered !== segments || foreign || misplaced) fail(`${level}: tiles differ from the source`)
}
console.log('ok')
