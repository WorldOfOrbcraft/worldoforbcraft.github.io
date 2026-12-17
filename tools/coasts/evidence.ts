// Evidence for docs/fine-coasts.md: how the published tiles relate to each other and to the site's Natural Earth layers.
// Distances are between independent public datasets (or between GSHHG resolutions), not against ground truth.
// Run: rtk proxy bun tools/coasts/evidence.ts  → prints JSON (and writes .local/coasts/evidence.json)
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {decodeTile, tilesFor, LEVELS, MICRO, tileKey, isCoastClass, isLakeClass, type LevelId} from './common'

const ROOT = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
type Box = readonly [number, number, number, number]
const REGIONS: {name: string; bounds: Box; layer: 'coasts' | 'lakes'}[] = [
  {name: 'Oslofjord', bounds: [10.2, 59.0, 11.0, 59.95], layer: 'coasts'},
  {name: 'Hong Kong', bounds: [113.8, 22.15, 114.45, 22.55], layer: 'coasts'},
  {name: 'San Francisco Bay', bounds: [-122.55, 37.45, -122.0, 38.1], layer: 'coasts'},
  {name: 'Sydney', bounds: [151.0, -34.1, 151.4, -33.7], layer: 'coasts'},
  {name: 'Chesapeake Bay mouth', bounds: [-76.5, 36.8, -75.9, 37.6], layer: 'coasts'},
  {name: 'Fiji, Viti Levu (antimeridian tiles)', bounds: [177.2, -18.4, 178.8, -17.2], layer: 'coasts'},
  {name: 'Lake Geneva', bounds: [6.1, 46.18, 6.95, 46.55], layer: 'lakes'},
  {name: 'Lake Victoria north shore', bounds: [32.5, -0.5, 34.0, 0.5], layer: 'lakes'},
]
const R = 6371008.8, RAD = Math.PI / 180

type Seg = [number, number, number, number]
function segmentsOf(level: LevelId, box: Box, layer: 'coasts' | 'lakes'): {segs: Seg[]; verts: [number, number][]} {
  const index = JSON.parse(readFileSync(`${ROOT}assets/coasts/${level}/index.json`, 'utf8')).tiles
  const segs: Seg[] = [], verts: [number, number][] = []
  const want = layer === 'coasts' ? isCoastClass : isLakeClass
  const inBox = (x: number, y: number) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]
  for (const {col, row} of tilesFor(box, LEVELS[level].tileDegrees)) {
    if (!index[tileKey(col, row)]) continue
    const t = decodeTile(gunzipSync(readFileSync(`${ROOT}assets/coasts/${level}/${tileKey(col, row)}.bin.gz`)), {level, col, row})
    for (let p = 0; p < t.classes.length; p++) {
      if (!want(t.classes[p])) continue
      for (let i = t.starts[p]; i < t.starts[p] + t.counts[p]; i++) {
        const x = t.points[2 * i] / MICRO, y = t.points[2 * i + 1] / MICRO
        if (inBox(x, y)) verts.push([x, y])
        if (i + 1 < t.starts[p] + t.counts[p]) segs.push([x, y, t.points[2 * i + 2] / MICRO, t.points[2 * i + 3] / MICRO])
      }
    }
  }
  return {segs, verts}
}

function naturalEarth(box: Box, layer: 'coasts' | 'lakes'): [number, number][] {
  const json = JSON.parse(readFileSync(`${ROOT}assets/geography/${layer}.geojson`, 'utf8'))
  const out: [number, number][] = []
  const visit = (c: unknown): void => {
    if (Array.isArray(c) && typeof c[0] === 'number') { const [x, y] = c as number[]; if (x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) out.push([x, y]); return }
    if (Array.isArray(c)) c.forEach(visit)
  }
  for (const f of json.features) visit(f.geometry?.coordinates)
  return out
}

/** Metres from a point to the nearest segment, local equirectangular (fine for the few-km distances measured). */
function nearest(p: [number, number], segs: Seg[]): number {
  const k = Math.cos(p[1] * RAD)
  let best = Infinity
  for (const [ax, ay, bx, by] of segs) {
    const x1 = (ax - p[0]) * k, y1 = ay - p[1], x2 = (bx - p[0]) * k, y2 = by - p[1]
    const dx = x2 - x1, dy = y2 - y1, l = dx * dx + dy * dy
    const t = l > 0 ? Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / l)) : 0
    const d = Math.hypot(x1 + t * dx, y1 + t * dy)
    if (d < best) best = d
  }
  return best * RAD * R
}

const quantile = (v: number[], q: number) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN }
const summary = (v: number[]) => ({n: v.length, median: Math.round(quantile(v, .5)), p90: Math.round(quantile(v, .9)), p99: Math.round(quantile(v, .99)), max: Math.round(quantile(v, 1))})
function spacing(segs: Seg[]) {
  return Math.round(quantile(segs.map(([ax, ay, bx, by]) => Math.hypot((bx - ax) * Math.cos(ay * RAD), by - ay) * RAD * R), .5))
}

const results = REGIONS.map(({name, bounds, layer}) => {
  const f = segmentsOf('f', bounds, layer), h = segmentsOf('h', bounds, layer), ne = naturalEarth(bounds, layer)
  return {
    name, layer, bounds,
    vertices: {full: f.verts.length, high: h.verts.length, naturalEarth10m: ne.length},
    medianSpacingM: {full: spacing(f.segs), high: spacing(h.segs)},
    // High is a vertex subset of full (GSHHG's own Douglas-Peucker reduction): the error of drawing high is full -> high.
    highToFullM: summary(h.verts.map(p => nearest(p, f.segs))),
    fullToHighM: summary(f.verts.map(p => nearest(p, h.segs))),
    naturalEarthToFullM: summary(ne.map(p => nearest(p, f.segs))),
  }
})
const out = JSON.stringify({generated: new Date().toISOString().slice(0, 10), results}, null, 1)
mkdirSync(`${ROOT}.local/coasts`, {recursive: true})
writeFileSync(`${ROOT}.local/coasts/evidence.json`, out)
console.log(out)
