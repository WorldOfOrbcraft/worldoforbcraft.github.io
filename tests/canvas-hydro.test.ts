import {expect, test} from 'bun:test'
import {existsSync} from 'node:fs'
import {createCanvasHydro, hydroGround, newGround, seaShare} from '../src/canvasHydro'
import {HYDRO_NODATA, HYDRO_UNREACHED, oceanWet} from '../src/earthDetail'
import {createHydro, type HydroWindow} from '../src/hydro'

// ── synthetic windows ────────────────────────────────────────────────────────────────────────────────────────────────
function windowOf(bounds: [number, number, number, number], width: number, height: number,
                  fill: (lon: number, lat: number) => [number, number]): HydroWindow {
  const heights = new Int16Array(width * height), spill = new Int16Array(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const lon = bounds[0] + (x + .5) * (bounds[2] - bounds[0]) / width, lat = bounds[3] - (y + .5) * (bounds[3] - bounds[1]) / height
    const [h, s] = fill(((lon + 180) % 360 + 360) % 360 - 180, lat)
    heights[y * width + x] = h; spill[y * width + x] = s
  }
  return {bounds, width, height, heights, spill}
}
/** A 1° globe: ocean (-3000 / -3000) with a closed depression (-100 / +60) at 20…30°E, 20…30°N. */
const globe = () => windowOf([-180, -90, 180, 90], 360, 180, (lon, lat) =>
  lon > 20 && lon < 30 && lat > 20 && lat < 30 ? [-100, 60] : [-3000, -3000])

test('the overview reads cell-centred, wraps at the antimeridian and agrees with the shader\'s CPU ocean rule', () => {
  const hydro = createCanvasHydro(() => {}), g = newGround()
  const o = windowOf([-180, -90, 180, 90], 36, 18, (lon, lat) => [Math.round(lon * 10 + lat), Math.round(lon * 5 - lat * 3)])
  const f = hydro.update({hydro: o})!
  // A cell centre returns exactly the cell.
  hydroGround(f, -175, 85, g)
  expect(g.level).toBe(1)
  expect(g.h).toBe(o.heights[0])
  // Across the antimeridian the bilinear blend joins the last and the first column.
  hydroGround(f, 180, 85, g)
  expect(g.h).toBeCloseTo((o.heights[35] + o.heights[0]) / 2, 6)
  hydroGround(f, -180, 85, g)
  expect(g.h).toBeCloseTo((o.heights[35] + o.heights[0]) / 2, 6)
  // The share-and-height rule is earthDetail's oceanWet (the shader's reference) at any point and level.
  let seed = 7
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < 4000; i++) {
    const lon = -200 + 400 * rand(), lat = -89 + 178 * rand(), level = -2000 + 4000 * rand()
    hydroGround(f, lon, lat, g)
    const ours = seaShare(g, level) >= .5 && g.h <= level
    expect(ours).toBe(oceanWet(g.h, [g.s0, g.s1, g.s2, g.s3], level, g.fx, g.fy))
  }
})

test('missing and unreached spill never join the sea; a missing height falls back to the coarser grid', () => {
  const hydro = createCanvasHydro(() => {}), g = newGround()
  const o = globe()
  const r = windowOf([10, 10, 40, 40], 60, 60, (lon, lat) => lon > 24 && lon < 26 && lat > 24 && lat < 26 ? [HYDRO_NODATA, HYDRO_NODATA]
    : lat > 35 ? [-50, HYDRO_UNREACHED] : [-60, HYDRO_NODATA])
  const f = hydro.update({hydro: o, regional: r})!
  hydroGround(f, 15, 15, g)
  expect(g.level).toBe(2)
  expect(g.h).toBe(-60)
  expect(seaShare(g, 30000)).toBe(0)
  hydroGround(f, 15, 38, g)
  expect(seaShare(g, 30000)).toBe(0)
  // The hole in the regional window: the overview's depression answers.
  hydroGround(f, 25, 25, g)
  expect(g.level).toBe(1)
  expect(g.h).toBe(-100)
  expect(seaShare(g, 59)).toBe(0)
  expect(seaShare(g, 60)).toBe(1)
})

test('a regional window across the dateline is read on both sides and feathers into the overview at its edge', () => {
  const hydro = createCanvasHydro(() => {}), g = newGround()
  // The overview says closed (+500) everywhere; the window, 170°E … 170°W, says open (-10).
  const o = windowOf([-180, -90, 180, 90], 360, 180, () => [-20, 500])
  const r = windowOf([170, 50, 190, 60], 120, 60, () => [-40, -10])
  const f = hydro.update({hydro: o, regional: r})!
  for (const lon of [179.9, 180, -180, -179.9, -175, 175]) {
    hydroGround(f, lon, 55, g)
    expect(g.level).toBe(2)
    expect(g.h).toBeCloseTo(-40, 6)
    expect(seaShare(g, 0)).toBe(1)
  }
  // At the edge the height blends towards the overview and the coarser connectivity rules.
  hydroGround(f, 170.01, 55, g)
  expect(g.h).toBeGreaterThan(-40)
  expect(seaShare(g, 0)).toBe(0)
  hydroGround(f, 169, 55, g)
  expect(g.level).toBe(1)
})

test('basin zones are read by cell with their levels; bad inputs are refused once and read as absent', () => {
  const warnings: string[] = []
  const hydro = createCanvasHydro(m => warnings.push(m)), g = newGround()
  const zones = new Uint8Array(4 * 2).fill(0)
  zones[1] = 1; zones[6] = 2
  const basin = {bounds: [-2, -1, 2, 1] as const, width: 4, height: 2, zones, levels: [-20, Number.NaN] as const}
  let f = hydro.update({basin})!
  expect(f.basin?.levels).toEqual([-20, 0])
  hydroGround(f, -.5, .5, g)
  expect(g.zone).toBe(1)
  hydroGround(f, .5, -.5, g)
  expect(g.zone).toBe(2)
  hydroGround(f, 1.5, .5, g)
  expect(g.zone).toBe(0)
  hydroGround(f, 5, 0, g)
  expect(g.zone).toBe(0)
  // The same object again is not revalidated; new levels on the same zones are taken.
  expect(hydro.update({basin})!.basin).toBe(f.basin)
  const moved = {...basin, levels: [-80, 3] as const}
  f = hydro.update({basin: moved})!
  expect(f.basin?.levels).toEqual([-80, 3])
  // Refused: shape, types, bounds. Reported once per reason; the layer reads as absent.
  const bad = {bounds: [0, 0, 1, 1] as const, width: 3, height: 2, zones: new Uint8Array(5), levels: [0, 0] as const}
  const crooked = {bounds: [10, 5, 10, 6] as const, width: 2, height: 2, heights: new Int16Array(4), spill: new Int16Array(4)}
  const short = {...globe(), spill: new Int16Array(3)}
  expect(hydro.update({basin: bad, regional: crooked, hydro: short})).toBeUndefined()
  expect(hydro.update({basin: bad, regional: crooked, hydro: short})).toBeUndefined()
  expect(warnings.length).toBe(3)
  const stats = hydro.stats()
  expect(Object.keys(stats.rejected).sort()).toEqual(['basin', 'hydro', 'regional'])
  expect(stats.overview || stats.regional || stats.basin).toBe(false)
  // Undefined details, or a page that stops passing them, release everything.
  expect(hydro.update(undefined)).toBeUndefined()
  expect(hydro.stats()).toEqual({overview: false, regional: false, basin: false, rejected: {}})
})

test('sampling a frame allocates nothing per point', () => {
  const hydro = createCanvasHydro(() => {}), g = newGround()
  const f = hydro.update({hydro: globe(), regional: windowOf([170, 50, 190, 60], 120, 60, () => [-40, -10])})!
  const n = 2_000_000
  let sum = 0
  const t0 = performance.now()
  for (let i = 0; i < n; i++) { hydroGround(f, -180 + (i % 3600) * .1, -60 + (i % 1200) * .1, g); sum += g.h + seaShare(g, 10) }
  const ms = performance.now() - t0
  expect(Number.isFinite(sum)).toBe(true)
  // A loose ceiling, only to catch a per-point allocation or a scan; the measured figure is in docs/canvas-earth.md.
  expect(ms / n).toBeLessThan(.002)
})

// ── the real assets/hydro, through the page's own reader, with no network ───────────────────────────────────────────
const ROOT = new URL('../assets/hydro/', import.meta.url)
const real = existsSync(new URL('overview.bin.gz', ROOT))
function localHydro() {
  const fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input), name = url.slice(url.lastIndexOf('/') + 1)
    const file = Bun.file(new URL(name, ROOT))
    if (!(await file.exists())) return new Response('missing', {status: 404})
    return new Response(file.stream(), {status: 200, headers: {'content-length': String(file.size)}})
  }) as typeof globalThis.fetch
  return createHydro(() => {}, {baseUrl: 'local/', fetch, verify: false})
}

test.skipIf(!real)('real ETOPO hydro: closed basins stay out of the sea until their spill level, the open sea does not', async () => {
  const h = localHydro()
  try {
    await h.load()
    const hydro = createCanvasHydro(() => {}), g = newGround()
    const f = hydro.update({hydro: h.overview})!
    const open = (lon: number, lat: number, level: number) => { hydroGround(f, lon, lat, g); return seaShare(g, level) >= .5 }
    // The Mediterranean (sill about -283 m) stays connected at a glacial lowstand and above.
    for (const L of [-130, -60, 0, 10, 70]) expect(open(18, 35, L)).toBe(true)
    // The Caspian and the Black Sea (+54 m on this grid), the Dead Sea (+64) and Qattara (+65) are closed at 0 and +10.
    for (const [lon, lat, spill] of [[51, 42, 54], [34, 43, 54], [35.5, 31.5, 64], [27.1, 29.6, 65]]) {
      for (const L of [-60, 0, 10]) expect(open(lon, lat, L)).toBe(false)
      expect(open(lon, lat, spill)).toBe(true)
    }
    // Death Valley and Turpan stay closed at the all-ice-melted level.
    expect(open(-116.85, 36.25, 70)).toBe(false)
    expect(open(89.25, 42.65, 70)).toBe(false)
    // The Bering Sea is open on both sides of the dateline.
    expect(open(179.99, 58, 0)).toBe(true)
    expect(open(-179.99, 58, 0)).toBe(true)

    // 60″ windows: the documented floors and spill levels (docs/hydro.md) and a window across the dateline.
    const signal = new AbortController().signal
    for (const [b, floor, spill] of [[[35, 31, 36, 32], -427, 64], [[26.5, 29, 28, 30.5], -129, 65]] as const) {
      const w = await h.window(b, signal)
      let mi = 0
      for (let i = 0; i < w.heights.length; i++) if (w.heights[i] < w.heights[mi]) mi = i
      expect([w.heights[mi], w.spill[mi]]).toEqual([floor, spill])
      const x = mi % w.width, y = Math.floor(mi / w.width)
      const lon = w.bounds[0] + (x + .5) * (w.bounds[2] - w.bounds[0]) / w.width, lat = w.bounds[3] - (y + .5) * (w.bounds[3] - w.bounds[1]) / w.height
      const fr = hydro.update({hydro: h.overview, regional: w})!
      hydroGround(fr, lon, lat, g)
      expect(g.level).toBe(2)
      expect(g.h).toBeCloseTo(floor, 3)
      expect(seaShare(g, spill - 1)).toBe(0)
      expect(seaShare(g, spill)).toBe(1)
    }
    const bering = await h.window([178, 57, 182, 59], signal)
    expect(bering.bounds[2]).toBeGreaterThan(180)
    const fb = hydro.update({hydro: h.overview, regional: bering})!
    for (const lon of [179.5, -179.5, -178.5]) {
      hydroGround(fb, lon, 58, g)
      expect(g.level).toBe(2)
      expect(seaShare(g, 0)).toBe(1)
    }
  } finally { h.dispose() }
}, 120_000)
