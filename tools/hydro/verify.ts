// Verify assets/hydro against the source GeoTIFF, the existing elevation assets and an
// independent multi-level flood fill.   bun tools/hydro/verify.ts [--out assets/hydro]
import {createHash} from 'node:crypto'
import {readFileSync, writeFileSync, readdirSync, existsSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {gunzipSync} from 'node:zlib'
import {ANCHORS, COLUMNS, HEIGHT, NODATA, ROWS, SEED_COMPONENT_MAX_M, TILE, UNREACHED, WIDTH, cellOf, centreOf, readEtopoInt16} from './common'

const site = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const argAt = process.argv.indexOf('--out')
const dir = resolve(site, argAt > 0 ? process.argv[argAt + 1] : 'assets/hydro')
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
const failures: string[] = []
const check = (ok: boolean, message: string) => { if (!ok) { failures.push(message); console.error('FAIL', message) } }
const t0 = performance.now(), log = (m: string) => console.log(`[${((performance.now() - t0) / 1000).toFixed(1)} s] ${m}`)

// 1. Files, checksums, payload sizes and hashes; rebuild the full planes.
const spillName = manifest.planes.spillExcessM ? 'spillExcessM' : 'spillM'
check(manifest.width === WIDTH && manifest.height === HEIGHT && manifest.tileSize === TILE && manifest.columns === COLUMNS && manifest.rows === ROWS, 'manifest grid')
const sums = new Map(readFileSync(join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n').map(l => [l.slice(66), l.slice(0, 64)]))
check(sums.size === COLUMNS * ROWS + 1, `SHA256SUMS lists ${sums.size} files`)
check(readdirSync(dir).length === COLUMNS * ROWS + 3, 'directory holds exactly the tiles, overview, manifest and SHA256SUMS')
const heights = new Int16Array(WIDTH * HEIGHT), spill = new Int16Array(WIDTH * HEIGHT), payload = createHash('sha256')
let gzBytes = 0
for (let row = 0; row < ROWS; row++) for (let col = 0; col < COLUMNS; col++) {
  const name = `${col}-${row}.bin.gz`, bytes = readFileSync(join(dir, name)); gzBytes += bytes.length
  check(createHash('sha256').update(bytes).digest('hex') === sums.get(name), `checksum ${name}`)
  const raw = gunzipSync(bytes); payload.update(raw)
  check(raw.length === manifest.encoding.tilePayloadBytes, `payload size ${name}`)
  const v = new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2), n = TILE * TILE
  for (let r = 0; r < TILE; r++) {
    const dst = (row * TILE + r) * WIDTH + col * TILE
    heights.set(v.subarray(r * TILE, r * TILE + TILE), dst)
    spill.set(v.subarray(n + r * TILE, n + r * TILE + TILE), dst)
  }
}
check(payload.digest('hex') === manifest.tilesPayloadSha256, 'tile payload hash')
if (spillName === 'spillExcessM') for (let i = 0; i < spill.length; i++) if (heights[i] !== NODATA && spill[i] !== UNREACHED) spill[i] += heights[i]
log(`read ${COLUMNS * ROWS} tiles, ${(gzBytes / 1e6).toFixed(1)} MB`)

// 2. Heights equal the full-resolution source, cell for cell.
{
  const {heights: src, info} = readEtopoInt16(resolve(site, '.local/elevation/noaa-surface.tif'))
  check(info.sha256 === manifest.source.sha256, 'source sha256')
  let diff = 0
  for (let i = 0; i < src.length; i++) if (src[i] !== heights[i]) diff++
  check(diff === 0, `${diff} heights differ from the source decode`)
  log('heights match the source decode')
}

// 3. Independent decoder check: area-weighted means of the decoded heights reproduce the
// site's rasterio-built 12288 x 6144 elevation tiles within quantization (0.5 m + 0.5 m).
const elevationCheck = (() => {
  const em = JSON.parse(readFileSync(resolve(site, 'assets/elevation/manifest.json'), 'utf8'))
  const ew = em.width, eh = em.height, et = em.tileSize, cache = new Map<string, Int16Array>()
  let state = 2022, worst = 0, count = 0
  const rand = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
  for (let s = 0; s < 3000; s++) {
    const ex = Math.floor(rand() * ew), ey = Math.floor(rand() * eh), key = `${Math.floor(ex / et)}-${Math.floor(ey / et)}`
    if (!cache.has(key)) { const raw = gunzipSync(readFileSync(resolve(site, 'assets/elevation', `${key}.bin.gz`))); cache.set(key, new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2)) }
    const expected = cache.get(key)![(ey % et) * et + ex % et]
    const left = ex * WIDTH / ew, right = (ex + 1) * WIDTH / ew, top = ey * HEIGHT / eh, bottom = (ey + 1) * HEIGHT / eh
    let sum = 0, weight = 0
    for (let y = Math.floor(top); y < Math.ceil(bottom); y++) for (let x = Math.floor(left); x < Math.ceil(right); x++) {
      const w = (Math.min(x + 1, right) - Math.max(x, left)) * (Math.min(y + 1, bottom) - Math.max(y, top))
      sum += w * heights[y * WIDTH + x]; weight += w
    }
    worst = Math.max(worst, Math.abs(sum / weight - expected)); count++
  }
  check(worst <= 1.001, `decoder vs rasterio elevation assets: worst ${worst} m`)
  log(`decoder agrees with rasterio-built elevation assets: ${count} samples, worst ${worst.toFixed(3)} m`)
  return {samples: count, worstM: +worst.toFixed(4)}
})()

// 4. Local fixed point: spill >= height; non-seed cells satisfy spill = max(height, min neighbour spill).
const nb = (c: number, out: Int32Array) => {
  const x = c % WIDTH, half = WIDTH / 2
  out[0] = x > 0 ? c - 1 : c + WIDTH - 1
  out[1] = x + 1 < WIDTH ? c + 1 : c - WIDTH + 1
  out[2] = c >= WIDTH ? c - WIDTH : (x < half ? c + half : c - half)
  out[3] = c < WIDTH * (HEIGHT - 1) ? c + WIDTH : (x < half ? c + half : c - half)
}
{
  const n4 = new Int32Array(4)
  let bad = 0, below = 0
  for (let c = 0; c < spill.length; c++) {
    const h = heights[c], s = spill[c]
    if (s < h) below++
    if (h <= SEED_COMPONENT_MAX_M && s === h) continue // possible seed-component cell
    nb(c, n4)
    let m = 32767
    for (let k = 0; k < 4; k++) if (spill[n4[k]] < m) m = spill[n4[k]]
    if (s !== Math.max(h, m)) bad++
  }
  check(below === 0, `${below} cells with spill below height`)
  check(bad === 0, `${bad} cells break spill = max(height, min neighbour spill)`)
  log('local minimax fixed point holds')
}

// 5. Independent flood fills at several sea levels from the ocean anchors.
const visited = new Uint8Array(WIDTH * HEIGHT), queue = new Int32Array(WIDTH * HEIGHT)
const area = new Float64Array(HEIGHT), R = 6371.0088
for (let y = 0; y < HEIGHT; y++) area[y] = (Math.PI / WIDTH * 2) * R * R * (Math.sin((90 - y / 60) * Math.PI / 180) - Math.sin((90 - (y + 1) / 60) * Math.PI / 180))
const anchorCells = Object.values(ANCHORS).map(([lon, lat]) => cellOf(lon, lat).index)
function flood(level: number, from: number[]) {
  visited.fill(0)
  let head = 0, tail = 0
  const n4 = new Int32Array(4)
  for (const s of from) if (heights[s] <= level && !visited[s]) { visited[s] = 1; queue[tail++] = s }
  while (head < tail) {
    const c = queue[head++]; nb(c, n4)
    for (let k = 0; k < 4; k++) { const m = n4[k]; if (!visited[m] && heights[m] !== NODATA && heights[m] <= level) { visited[m] = 1; queue[tail++] = m } }
  }
  return tail
}
const pacificOnly = flood(SEED_COMPONENT_MAX_M, [anchorCells[0]])
const anchorsJoined = Object.keys(ANCHORS).filter((_, i) => visited[anchorCells[i]])
log(`deep component from the Pacific anchor at ${SEED_COMPONENT_MAX_M} m: ${pacificOnly} cells; reaches ${anchorsJoined.length}/5 anchors`)
const levels = [-1000, -130, -120, -60, -20, -1, 0, 1, 10, 30, 70, 120]
const levelStats: Record<string, unknown>[] = []
for (const level of levels) {
  const cells = flood(level, anchorCells)
  let mismatch = 0, oceanKm2 = 0, dryBelowKm2 = 0, dryBelowCells = 0
  for (let y = 0; y < HEIGHT; y++) for (let x = 0, i = y * WIDTH; x < WIDTH; x++, i++) {
    const wet = spill[i] <= level && spill[i] !== NODATA
    if (wet !== (visited[i] === 1)) mismatch++
    if (wet) oceanKm2 += area[y]
    else if (heights[i] <= level) { dryBelowKm2 += area[y]; dryBelowCells++ }
  }
  check(mismatch === 0, `level ${level}: ${mismatch} cells differ from the independent flood fill`)
  levelStats.push({levelM: level, oceanCells: cells, oceanFraction: +(oceanKm2 / (4 * Math.PI * R * R)).toFixed(5),
    enclosedBelowLevelKm2: Math.round(dryBelowKm2), enclosedBelowLevelCells: dryBelowCells, mismatches: mismatch})
  log(`level ${level} m: ${cells} ocean cells, ocean ${(100 * oceanKm2 / (4 * Math.PI * R * R)).toFixed(2)} %, ${mismatch} mismatches`)
}

// 6. Samples: closed depressions (minimum of a box), marginal seas behind straits, coasts, poles, dateline.
type Box = [number, number, number, number]
function lowest([w, s, e, n]: Box) {
  const a = cellOf(w, n), b = cellOf(e, s)
  let best = -1
  for (let y = a.row; y <= b.row; y++) for (let x = a.col; x <= b.col; x++) { const i = y * WIDTH + x; if (best < 0 || heights[i] < heights[best]) best = i }
  return best
}
const at = (i: number) => { const x = i % WIDTH, y = (i - x) / WIDTH, [lon, lat] = centreOf(x, y); return {lon: +lon.toFixed(4), lat: +lat.toFixed(4), heightM: heights[i], spillM: spill[i]} }
const depressions: Record<string, Box> = {
  'Dead Sea': [35.3, 31.0, 35.7, 31.9], 'Caspian Sea': [47, 37, 54, 47], 'Qattara Depression': [26, 29, 29.5, 30.5],
  'Death Valley': [-117.1, 35.9, -116.6, 36.6], 'Turpan Depression': [88.5, 42.3, 90, 43], 'Lake Eyre (Kati Thanda)': [136.5, -29.5, 138.5, -27.5],
  'Lake Assal (Afar)': [42.3, 11.5, 42.6, 11.8], 'Danakil Depression': [40.2, 13.9, 40.6, 14.5], 'Chott Melrhir': [5.5, 33.8, 7, 34.5],
  'Salton Trough': [-116.2, 33, -115.5, 33.6], 'Karagiye (Mangyshlak)': [51.3, 43.3, 51.8, 43.8],
}
const depressionResults: Record<string, unknown> = {}
for (const [name, box] of Object.entries(depressions)) {
  const r = at(lowest(box)); depressionResults[name] = r
  check(r.spillM > 0, `${name}: lowest cell spill ${r.spillM} m should be above sea level (closed basin)`)
}
// Marginal seas: [lon, lat, min spill, max spill] where a range is asserted; null reports only.
const seas: Record<string, [number, number, number | null, number | null, string]> = {
  'Mediterranean (Ionian)': [18, 34, -400, -150, 'Strait of Gibraltar, Camarinal Sill about -284 m'],
  'Red Sea (central)': [38.5, 21, -200, -80, 'Bab-el-Mandeb, Hanish Sill about -137 m'],
  'Baltic Sea (Gotland)': [19.5, 57.5, -40, 0, 'Danish straits, Darss and Drogden sills about -18 and -8 m'],
  'Black Sea (central)': [34, 43, null, null, 'Bosporus, sill about -35 m, channel 0.7-3.7 km wide (1-2 cells)'],
  'Sea of Marmara': [28, 40.8, null, null, 'Dardanelles, sill about -65 m'],
  'Persian Gulf': [51, 27, -150, 0, 'Strait of Hormuz'],
  'Gulf of Bothnia': [20.5, 62.5, -60, 0, 'Aland and Archipelago seas'],
  'Hudson Bay': [-85, 60, -300, 0, 'Hudson Strait'],
  'Chukchi Sea': [-168, 70, -200, 0, 'Bering Strait about -50 m'],
  'Sea of Japan': [135, 40, -300, -10, 'Tsushima, Tsugaru, La Perouse and Tatar straits'],
  'Arafura Sea / Gulf of Carpentaria': [139, -14, -100, 0, 'Torres Strait shoals, -10 to -15 m'],
}
const seaResults: Record<string, unknown> = {}
for (const [name, [lon, lat, lo, hi, note]] of Object.entries(seas)) {
  const r = at(cellOf(lon, lat).index); seaResults[name] = {...r, gateway: note}
  if (lo !== null && hi !== null) check(r.spillM >= lo && r.spillM <= hi, `${name}: spill ${r.spillM} m outside [${lo}, ${hi}]`)
}
const pointResults: Record<string, unknown> = {}
const points: Record<string, [number, number, 'ocean' | 'report']> = {
  'Challenger Deep box minimum': [142.2, 11.37, 'ocean'], 'North Pole': [0, 89.995, 'ocean'], 'South Pole': [0, -89.995, 'report'],
  'Bering Sea west of 180': [179.99, 57, 'ocean'], 'Bering Sea east of -180': [-179.99, 57, 'ocean'],
  'Netherlands, Haarlemmermeer polder': [4.68, 52.3, 'report'], 'Netherlands, Zuidplaspolder': [4.6, 52.0, 'report'],
  'New Orleans': [-90.07, 29.95, 'report'], 'Bangladesh, Khulna': [89.55, 22.8, 'report'], 'Venice lagoon': [12.33, 45.43, 'report'],
  'Everest': [86.925, 27.988, 'report'], 'Lake Titicaca': [-69.4, -15.8, 'report'], 'Great Lakes, Lake Superior': [-87.5, 47.6, 'report'],
}
for (const [name, [lon, lat, kind]] of Object.entries(points)) {
  const i = name.startsWith('Challenger') ? lowest([lon - .3, lat - .3, lon + .3, lat + .3]) : cellOf(lon, lat).index
  const r = at(i); pointResults[name] = r
  if (kind === 'ocean') check(r.spillM === r.heightM && r.heightM < 0, `${name}: expected open ocean, got ${r.heightM}/${r.spillM}`)
}

// 7. Overview: dimensions and spot-checked lower medians.
const ov = gunzipSync(readFileSync(join(dir, 'overview.bin.gz')))
const ow = manifest.overview.width, oh = manifest.overview.height, f = manifest.overview.factor
check(ov.length === 4 * ow * oh && ow * f === WIDTH && oh * f === HEIGHT, 'overview size')
check(createHash('sha256').update(ov).digest('hex') === manifest.overview.payloadSha256, 'overview payload hash')
{
  const v = new Int16Array(ov.buffer, ov.byteOffset, ov.length / 2)
  let state = 7, bad = 0
  for (let s = 0; s < 5000; s++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const o = state % (ow * oh), ox = o % ow, oy = (o - ox) / ow, hs: number[] = [], ss: number[] = []
    for (let y = oy * f; y < oy * f + f; y++) for (let x = ox * f; x < ox * f + f; x++) { hs.push(heights[y * WIDTH + x]); ss.push(spill[y * WIDTH + x]) }
    hs.sort((a, b) => a - b); ss.sort((a, b) => a - b)
    const so = v[ow * oh + o] + (spillName === 'spillExcessM' ? v[o] : 0)
    if (v[o] !== hs[49] || so !== ss[49] || so < v[o]) bad++
  }
  for (let o = 0; o < ow * oh; o++) if (v[ow * oh + o] + (spillName === 'spillExcessM' ? v[o] : 0) < v[o]) bad++
  check(bad === 0, `overview: ${bad} bad cells`)
  log('overview verified')
}

const report = {
  generated: new Date().toISOString(), failures, elapsedS: +((performance.now() - t0) / 1000).toFixed(1), gzipBytes: gzBytes,
  decoderVsElevationAssets: elevationCheck, deepComponentFromPacific: {cells: pacificOnly, anchorsJoined},
  levels: levelStats, closedDepressions: depressionResults, marginalSeas: seaResults, points: pointResults,
}
if (existsSync(resolve(site, '.local/hydro'))) writeFileSync(resolve(site, '.local/hydro/verify-report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({failures, depressionResults, seaResults, pointResults, levelStats}, null, 1))
if (failures.length) process.exit(1)
