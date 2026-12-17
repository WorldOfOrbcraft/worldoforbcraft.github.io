// Build the static sea-water connectivity assets (assets/hydro) from NOAA's full-resolution
// ETOPO 2022 60" surface GeoTIFF with Orbcraft's shared spill solver.
//   bun tools/hydro/build.ts [--source .local/elevation/noaa-surface.tif] [--out assets/hydro]
//                            [--orbcraft ../orbcraft] [--replace] [--level 9] [--spill-plane absolute|excess]
// Default to lossless excess = spillM - heightM. Absolute remains available for comparison
// (about 45 % smaller after gzip); readers add the planes back.
import {existsSync, mkdirSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {dirname, join, relative, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {gzip} from 'node:zlib'
import {promisify} from 'node:util'
import {
  ANCHORS, COLUMNS, HEIGHT, NODATA, OVERVIEW_FACTOR, ROWS, SEED_COMPONENT_MAX_M, TILE, UNREACHED, WIDTH,
  cellOf, packPlanes, readEtopoInt16, sha256File,
} from './common'

const gz = promisify(gzip)
const site = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback }
const source = resolve(site, arg('--source', '.local/elevation/noaa-surface.tif'))
const out = resolve(site, arg('--out', 'assets/hydro'))
const orbcraft = resolve(site, arg('--orbcraft', '../orbcraft'))
const level = Number(arg('--level', '9'))
const excess = arg('--spill-plane', 'excess') === 'excess'
if (!['absolute', 'excess'].includes(arg('--spill-plane', 'excess'))) throw Error('--spill-plane is absolute or excess')
const OWN = /^(manifest\.json|overview\.bin\.gz|SHA256SUMS|\d+-\d+\.bin\.gz)$/

if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) throw Error('Little-endian host required')
if (existsSync(out)) {
  const files = readdirSync(out)
  if (files.some(f => !OWN.test(f))) throw Error(`${out} holds files this tool does not own`)
  if (files.length && !process.argv.includes('--replace')) throw Error(`${out} is not empty; pass --replace`)
  for (const f of files) rmSync(join(out, f))
} else mkdirSync(out, {recursive: true})

let peakRss = 0
const sample = () => { peakRss = Math.max(peakRss, process.memoryUsage().rss) }
const timer = setInterval(sample, 200)
const stages: Record<string, number> = {}
const stage = async <T>(name: string, run: () => T | Promise<T>) => {
  const start = performance.now(); const result = await run(); stages[name] = Math.round(performance.now() - start); sample()
  console.log(`${name}: ${(stages[name] / 1000).toFixed(1)} s, rss ${(process.memoryUsage().rss / 2 ** 30).toFixed(2)} GiB`)
  return result
}

const solverPath = join(orbcraft, 'src/terrain/spill.ts')
const {spillLevelsI16, downsampleSpillI16} = await import(pathToFileURL(solverPath).href) as typeof import('../../../orbcraft/src/terrain/spill')
const git = (...a: string[]) => { const r = Bun.spawnSync(['git', '-C', orbcraft, ...a]); return r.success ? r.stdout.toString().trim() : null }
const solver = {
  module: '@dajiaohuang/orbcraft src/terrain/spill.ts', function: 'spillLevelsI16', sha256: sha256File(solverPath),
  orbcraftCommit: git('rev-parse', 'HEAD'), solverUncommitted: (git('status', '--porcelain', '--', 'src/terrain/spill.ts') ?? '') !== '',
}

const {heights, info} = await stage('decode source', () => readEtopoInt16(source))
const seeds = Object.entries(ANCHORS).map(([name, [lon, lat]]) => {
  const {col, row, index} = cellOf(lon, lat), h = heights[index]
  if (h === NODATA || h > SEED_COMPONENT_MAX_M) throw Error(`Anchor ${name} samples ${h} m, not deep ocean`)
  return {name, lon, lat, col, row, index, heightM: h}
})
const result = await stage('spill solve', () => spillLevelsI16(heights, WIDTH, HEIGHT, {
  seeds: seeds.map(s => s.index), wrapX: true, crossPoles: true, nodata: NODATA, seedComponentMaxM: SEED_COMPONENT_MAX_M,
}))
const spill: Int16Array = result.spill
await stage('invariants', () => {
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i], s = spill[i]
    if (h === NODATA ? s !== NODATA : s < h || s === NODATA) throw Error(`Invariant broken at cell ${i}: ${h} / ${s}`)
  }
})
const toExcess = (h: Int16Array, s: Int16Array) => { for (let i = 0; i < s.length; i++) if (h[i] !== NODATA && s[i] !== UNREACHED) s[i] -= h[i] }

const sums: string[] = [], payload = createHash('sha256')
let overviewSum = ''
const overview = await stage('overview', async () => {
  const o = downsampleSpillI16(heights, spill, WIDTH, HEIGHT, OVERVIEW_FACTOR, NODATA)
  if (excess) toExcess(o.elevation, o.spill)
  const raw = packPlanes(o.elevation, o.spill, o.width, 0, 0, o.width, o.height)
  const bytes = await gz(raw, {level, memLevel: 9})
  writeFileSync(join(out, 'overview.bin.gz'), bytes)
  overviewSum = `${createHash('sha256').update(bytes).digest('hex')}  overview.bin.gz`
  return {width: o.width, height: o.height, bytes: bytes.length, payloadSha256: createHash('sha256').update(raw).digest('hex')}
})
if (excess) toExcess(heights, spill)
let tileBytes = 0, largest = 0
await stage('write tiles', async () => {
  const keys: [number, number][] = []
  for (let row = 0; row < ROWS; row++) for (let col = 0; col < COLUMNS; col++) keys.push([col, row])
  const pack = ([col, row]: [number, number]) => packPlanes(heights, spill, WIDTH, col * TILE, row * TILE, TILE, TILE)
  for (const key of keys) payload.update(pack(key)) // packed again below: keeps one tile per worker in memory
  let next = 0
  const sizes = new Array<number>(keys.length)
  await Promise.all(Array.from({length: 12}, async () => {
    for (let k; (k = next++) < keys.length;) {
      const [col, row] = keys[k], bytes = await gz(pack(keys[k]), {level, memLevel: 9})
      writeFileSync(join(out, `${col}-${row}.bin.gz`), bytes)
      sizes[k] = bytes.length
      sums[k] = `${createHash('sha256').update(bytes).digest('hex')}  ${col}-${row}.bin.gz`
    }
  }))
  tileBytes = sizes.reduce((a, b) => a + b, 0); largest = Math.max(...sizes)
})
writeFileSync(join(out, 'SHA256SUMS'), [...sums, overviewSum].sort((a, b) => a.slice(66).localeCompare(b.slice(66), 'en', {numeric: true})).join('\n') + '\n')

const manifest = {
  format: 'orbcraft-hydro-spill', formatVersion: 1,
  title: 'Static sea-water connectivity of Earth (spill levels) on the ETOPO 2022 60-arc-second grid',
  width: WIDTH, height: HEIGHT, cellSizeArcSeconds: 60, bounds: [-180, -90, 180, 90],
  registration: 'cell-centre: column x, row y sample lon = -180 + (x + 0.5) / 60, lat = 90 - (y + 0.5) / 60 (degrees)',
  rowOrder: 'north-to-south', columnOrder: 'west-to-east',
  tileSize: TILE, columns: COLUMNS, rows: ROWS, tileTemplate: '{col}-{row}.bin.gz',
  tileOrigin: 'tile 0-0 is the north-west corner (columns 0..431, rows 0..431); col grows east, row grows south',
  encoding: {
    container: 'gzip (RFC 1952), one stream per file',
    payload: `two consecutive planes of Int16 little-endian samples, heightM then ${excess ? 'spillExcessM' : 'spillM'}, each row-major north-to-south and west-to-east`,
    tilePayloadBytes: 2 * 2 * TILE * TILE, overviewPayloadBytes: 2 * 2 * overview.width * overview.height,
  },
  planes: {
    ...(excess ? {spillExcessM: {units: 'm', nodata: NODATA, unreached: UNREACHED, definition: 'spillM - heightM; add heightM to recover spillM as defined below'}} : {}),
    heightM: {units: 'm', quantization: 'NOAA Float32 rounded half-to-even to whole metres (max error 0.5 m)', nodata: NODATA},
    spillM: {
      units: 'm', nodata: NODATA, unreached: UNREACHED,
      definition: 'Lowest uniform sea level (same datum as heightM) at which the cell is under water and joined to the open ocean through cells that are all under water: the minimum over four-connected paths from the ocean seeds of the maximum heightM on the path, the cell included. spillM >= heightM. A cell is open ocean at sea level L exactly when spillM <= L.',
      connectivity: 'four neighbours; columns wrap at the antimeridian; each cell of the first and last row also joins the cell 180 degrees of longitude away in the same row (the step across the pole). Diagonal-only channels do not connect.',
      oceanSeeds: {anchors: seeds, seedComponentMaxM: SEED_COMPONENT_MAX_M,
        rule: 'Every cell joined to an anchor through cells at or below seedComponentMaxM is open ocean with spillM = heightM. Results above seedComponentMaxM do not depend on this rule.'},
      closedDepressions: 'Basins not joined to the seeds (Caspian, Dead Sea, Qattara, Death Valley and smaller sinks) take the level of their lowest outlet, so they stay dry at today\'s sea level even where heightM < 0.',
      solver: solver,
    },
  },
  overview: {path: 'overview.bin.gz', width: overview.width, height: overview.height, factor: OVERVIEW_FACTOR,
    aggregation: 'each plane separately: lower median (order statistic 50 of 100) of the valid cells of each 10 x 10 block; keeps spillM >= heightM; registration as above at 600 arc-seconds',
    payloadSha256: overview.payloadSha256},
  tilesPayloadSha256: payload.digest('hex'),
  tilesPayloadSha256Order: 'decompressed payloads concatenated in row-major tile order (row 0 col 0..49, then row 1, ...)',
  checksums: 'SHA256SUMS (of the gzip files; gzip bytes depend on the zlib build, payload hashes do not)',
  horizontalDatum: 'WGS 84', verticalDatum: 'EGM2008 geoid (heights and sea levels relative to it)',
  source: {
    name: 'NOAA NCEI ETOPO 2022 v1, 60 arc-second global relief, ice surface',
    url: 'https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/60s/60s_surface_elev_gtif/ETOPO_2022_v1_60s_N90W180_surface.tif',
    reference: 'https://doi.org/10.25921/fd45-gt74', license: 'CC0-1.0', sha256: info.sha256, bytes: info.bytes,
    gridChecks: 'Float32, deflate with floating-point predictor, 21600 x 10800, pixel scale 1/60 degree, tie point (-180, 90), nodata -99999',
    nodataCells: info.sourceNoDataCells, rangeM: info.rangeM, maxQuantizationErrorM: info.maxQuantizationErrorM,
    note: 'Read at full resolution from the single full-resolution image; no resampling. NOAA states the data are not for navigation.',
  },
  totals: {tiles: COLUMNS * ROWS, tileBytes, largestTileBytes: largest, overviewBytes: overview.bytes, assetBytes: tileBytes + overview.bytes},
  build: {tool: 'tools/hydro/build.ts', spillPlane: excess ? 'excess' : 'absolute', verify: 'tools/hydro/verify.ts', gzipLevel: level, docs: 'docs/hydro.md'},
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
clearInterval(timer); sample()
const report = {
  generated: new Date().toISOString(), source: relative(site, source), stages, peakRssGiB: +(peakRss / 2 ** 30).toFixed(2),
  reached: result.reached, nodata: result.nodata, maxSpillM: result.maxLevel, totals: manifest.totals, solver,
}
mkdirSync(join(site, '.local/hydro'), {recursive: true})
writeFileSync(join(site, '.local/hydro/build-report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report, null, 2))
