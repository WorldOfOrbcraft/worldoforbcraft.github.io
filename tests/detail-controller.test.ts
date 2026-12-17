import {afterEach, expect, test} from 'bun:test'
import type {EarthView} from '../src/earth'
import type {Hydro, HydroWindow} from '../src/hydro'
import type {FineElevation, FineElevationResult} from '../src/fineElevation'
import type {FineImage, FineImageResult} from '../src/fineImage'
import type {FineCoasts, FineCoastStats} from '../src/fineCoasts'
import {projectionFor} from '../src/navigation'
import {
  containsWindow, createDetailController, overlapsWindow, planWindow, viewWindow, windowLight,
  type DetailControllerOptions, type DetailFlags,
} from '../src/detailController'

// ── fixtures ───────────────────────────────────────────────────────────────────────────────────────────────────────
const view = (longitude: number, latitude: number, zoom: number, projection: EarthView['projection'] = 'orthographic', extra: Partial<EarthView> = {}): EarthView => ({
  width: 960, height: 720, longitude, latitude, zoom, projection, time: 0, sun: [longitude, 0], clouds: 0,
  atmosphere: false, mode: 'natural', seaLevel: 0, grid: false, lighting: true, ...extra,
})
const flags = (over: Partial<DetailFlags> = {}): DetailFlags => ({moving: false, remote: true, coasts: false, lakes: false, webgl: true, ...over})
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
async function settle() { for (let i = 0; i < 6; i++) await tick() }
/** Waits for a condition across macrotasks (the first dynamic import of a module takes a while). */
async function until(condition: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!condition() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5))
}

interface Deferred<T> { promise: Promise<T>, resolve(v: T): void, reject(e: unknown): void, signal: AbortSignal, args: unknown[] }

function overviewWindow(): HydroWindow {
  const width = 8, height = 4
  return {bounds: [-180, -90, 180, 90], width, height, heights: new Int16Array(width * height).fill(-100), spill: new Int16Array(width * height).fill(-100)}
}

function fakeHydro() {
  const calls = {load: 0, window: [] as Deferred<HydroWindow>[], request: [] as [number, number][]}
  let overview: HydroWindow | undefined
  let fine = false
  const hydro: Hydro = {
    async load() { calls.load++; overview ??= overviewWindow() },
    get overview() { return overview },
    sample(lon, lat) {
      if (!overview || Math.abs(lat) > 89) return undefined
      return fine ? {height: 12, spill: Number.POSITIVE_INFINITY, arcSeconds: 60} : {height: 10, spill: -3, arcSeconds: 600}
    },
    request(lon, lat) { calls.request.push([lon, lat]) },
    window(bounds, signal) {
      let d!: Deferred<HydroWindow>
      const promise = new Promise<HydroWindow>((resolve, reject) => { d = {promise: undefined!, resolve, reject, signal, args: [bounds]} })
      d.promise = promise
      signal.addEventListener('abort', () => d.reject(new DOMException('aborted', 'AbortError')))
      calls.window.push(d)
      return promise
    },
    dispose() {},
  }
  return {hydro, calls, setFine(v: boolean) { fine = v }}
}

function fakeElevation() {
  const calls: Deferred<FineElevationResult>[] = []
  const elevation: FineElevation = {
    load(bounds, width, height, signal) {
      let d!: Deferred<FineElevationResult>
      const promise = new Promise<FineElevationResult>((resolve, reject) => { d = {promise: undefined!, resolve, reject, signal, args: [bounds, width, height]} })
      d.promise = promise
      signal.addEventListener('abort', () => d.reject(new DOMException('aborted', 'AbortError')))
      calls.push(d)
      return promise
    },
    clear() {},
  }
  return {elevation, calls}
}

function elevationResult(width: number, height: number, missingFirstColumn = false): FineElevationResult {
  const values = new Float32Array(width * height).fill(1234.5), sourceIndex = new Uint8Array(width * height)
  if (missingFirstColumn) for (let y = 0; y < height; y++) { values[y * width] = Number.NaN; sourceIndex[y * width] = 255 }
  return {
    values, sourceIndex, missing: missingFirstColumn ? height : 0, failures: [], datum: 'EGM2008', arcSeconds: 1,
    sources: ['Copernicus GLO-30 test'], layers: [{id: 'glo30', source: 'Copernicus GLO-30 test', datum: 'EGM2008', arcSeconds: [1, 1], overview: false, repeated: false, cells: width * height}],
  }
}

function fakeImage() {
  const calls: Deferred<FineImageResult>[] = []
  const image: FineImage = {
    load(bounds, width, height, mode, signal) {
      let d!: Deferred<FineImageResult>
      const promise = new Promise<FineImageResult>((resolve, reject) => { d = {promise: undefined!, resolve, reject, signal, args: [bounds, width, height, mode]} })
      d.promise = promise
      signal.addEventListener('abort', () => d.reject(new DOMException('aborted', 'AbortError')))
      calls.push(d)
      return promise
    },
    dispose() {},
  }
  return {image, calls}
}
const imageResult = (metres: number): FineImageResult => ({image: {} as HTMLCanvasElement, credit: `test imagery ${metres}`, sourceUrl: 'x', metres, date: '2000-12-01', coverage: .7})

function fakeCoasts() {
  const requests: (readonly number[])[] = []
  let status: FineCoastStats['status'] = 'idle', covers = true
  const coasts: FineCoasts = {
    request(bounds) { requests.push(bounds); status = 'ready' },
    draw() { return status === 'ready' && covers },
    stats: () => ({ready: status === 'ready', credit: 'GSHHG test', sourceUrl: '', status, level: 'f', bounds: null, tiles: 1, points: 1, cacheBytes: 0}),
    dispose() {},
  }
  return {coasts, requests, setCovers(v: boolean) { covers = v }, setStatus(s: FineCoastStats['status']) { status = s }}
}

let clock = 1_000_000
const made: ReturnType<typeof createDetailController>[] = []
afterEach(() => { for (const c of made.splice(0)) c.dispose() })

function setup(extra: Partial<DetailControllerOptions> = {}) {
  const h = fakeHydro(), e = fakeElevation(), i = fakeImage(), c = fakeCoasts()
  const counts = {elevationModule: 0, imageModule: 0, changes: 0}
  const controller = createDetailController(() => { counts.changes++ }, {
    hydro: h.hydro,
    fineElevation: async () => { counts.elevationModule++; return e.elevation },
    fineImage: async () => { counts.imageModule++; return i.image },
    fineCoasts: async () => c.coasts,
    now: () => clock, settleMs: 0, pixelRatio: () => 1, online: () => true,
    ...extra,
  })
  made.push(controller)
  return {controller, h, e, i, c, counts}
}

// ── geometry ───────────────────────────────────────────────────────────────────────────────────────────────────────
test('viewWindow follows what each projection shows', () => {
  for (const p of ['orthographic', 'equal-earth', 'mercator'] as const) {
    const v = view(7.5, 46, 10, p)
    const w = viewWindow(projectionFor(v), v.width, v.height)!
    expect(w).toBeDefined()
    expect(containsWindow(w.bounds, [7.45, 45.95, 7.55, 46.05])).toBe(true)
    expect(w.ground).toBeLessThan(3)
    expect(w.center[0]).toBeCloseTo(7.5, 3)
    expect(w.center[1]).toBeCloseTo(46, 3)
    expect(w.pixelsPerDegree).toBeGreaterThan(300)
  }
})

test('viewWindow keeps one window across the antimeridian and opens to 360° when a pole is visible', () => {
  const v = view(180, -17, 9)
  const w = viewWindow(projectionFor(v), v.width, v.height)!
  expect(w.bounds[0]).toBeLessThan(180)
  expect(w.bounds[2]).toBeGreaterThan(180)
  expect(w.bounds[2] - w.bounds[0]).toBeLessThan(5)
  expect(w.bounds[0]).toBeGreaterThanOrEqual(-180)
  const polar = view(30, 88, 6)
  const p = viewWindow(projectionFor(polar), polar.width, polar.height)!
  expect(p.bounds[3]).toBe(90)
  expect(p.bounds[2] - p.bounds[0]).toBe(360)
  const globe = view(0, 0, 1)
  const g = viewWindow(projectionFor(globe), globe.width, globe.height)!
  expect(g.ground).toBeGreaterThan(100)
})

test('planWindow adds an adaptive margin, snaps, caps and lowers resolution before cutting the view', () => {
  const w = {bounds: [7, 45.5, 8, 46.25] as const, center: [7.5, 45.9] as const, ground: 1, pixelsPerDegree: 900}
  const a = planWindow(w, 3, 900, 1024, 4096)!
  expect(containsWindow(a.bounds, w.bounds)).toBe(true)
  expect(a.bounds[2] - a.bounds[0]).toBeLessThanOrEqual(3)
  expect(a.width).toBeLessThanOrEqual(1024)
  expect((4 * Math.log2(a.perDegree)) % 1).toBeCloseTo(0, 9)
  expect(a.perDegree * 1.25 * 1).toBeLessThanOrEqual(1024)
  // A small pan stays inside the margin (no new request), and planning it again gives the same window.
  expect(containsWindow(a.bounds, [7.01, 45.51, 8.01, 46.26])).toBe(true)
  const b = planWindow({...w, bounds: [7.002, 45.501, 8.002, 46.251], center: [7.502, 45.901]}, 3, 900, 1024, 4096)!
  expect(b.bounds).toEqual(a.bounds)
  // Too wide for 1024 cells at 900 px/°: the resolution steps down, the view stays whole.
  const wide = planWindow({...w, bounds: [5, 44, 7.8, 46.6], center: [6.4, 45.3]}, 3, 900, 1024, 4096)!
  expect(containsWindow(wide.bounds, [5, 44, 7.8, 46.6])).toBe(true)
  expect(wide.perDegree).toBeLessThan(900)
  // Wider than the cap: the cap around the centre.
  const capped = planWindow({...w, bounds: [0, 40, 40, 50], center: [20, 45]}, 16)!
  expect(capped.bounds[2] - capped.bounds[0]).toBeLessThanOrEqual(16)
  expect(containsWindow(capped.bounds, [19, 44, 21, 46])).toBe(true)
  // Latitudes clamp at the pole; longitudes start in [-180, 180).
  const pole = planWindow({bounds: [170, 86, 190, 90], center: [180, 88], ground: 4, pixelsPerDegree: 100}, 28)!
  expect(pole.bounds[3]).toBe(90)
  expect(pole.bounds[0]).toBeGreaterThanOrEqual(-180)
  expect(pole.bounds[0]).toBeLessThan(180)
})

test('window helpers wrap longitudes and the light test sees the terminator', () => {
  expect(containsWindow([170, -20, 190, -10], [-179, -15, -175, -12])).toBe(true)
  expect(containsWindow([170, -20, 190, -10], [160, -15, 175, -12])).toBe(false)
  expect(overlapsWindow([170, -20, 190, -10], [-175, -15, -170, -12])).toBe(true)
  expect(overlapsWindow([0, 0, 10, 10], [20, 0, 30, 10])).toBe(false)
  expect(windowLight([0, 0, 1, 1], [0, 0])).toEqual({day: true, night: false})
  expect(windowLight([180, 0, 181, 1], [0, 0])).toEqual({day: false, night: true})
})

// ── scheduling ─────────────────────────────────────────────────────────────────────────────────────────────────────
test('the local overview comes first, then a regional window once still; motion asks for nothing', async () => {
  const {controller, h} = setup({settleMs: 200})
  controller.update(view(35, 31, 7), flags({moving: true}))
  await settle()
  expect(h.calls.load).toBe(1)
  expect(controller.details.hydro).toBeDefined()
  expect(h.calls.window.length).toBe(0)
  controller.update(view(35.2, 31, 7), flags({moving: true}))
  controller.update(view(35.2, 31, 7), flags())
  expect(h.calls.window.length).toBe(0) // not yet settled
  clock += 250
  controller.update(view(35.2, 31, 7), flags())
  expect(h.calls.window.length).toBe(1)
  const [bounds] = h.calls.window[0].args as [readonly number[]]
  expect(bounds[2] - bounds[0]).toBeLessThanOrEqual(28)
  h.calls.window[0].resolve({...overviewWindow(), bounds: bounds as never})
  await settle()
  expect(controller.details.regional).toBeDefined()
  expect(controller.stats().regional).toBe(true)
  // A small pan inside the window: no new request, same details object.
  const before = controller.details
  controller.update(view(35.25, 31.02, 7), flags())
  clock += 250
  controller.update(view(35.25, 31.02, 7), flags())
  expect(h.calls.window.length).toBe(1)
  expect(controller.details).toBe(before)
})

test('remote=false contacts no external source and shows no remote layer', async () => {
  let fetched = 0
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => { fetched++; throw new Error('no network in this test') }) as unknown as typeof fetch
  try {
    const {controller, counts, e, i} = setup()
    for (let k = 0; k < 3; k++) { controller.update(view(7.5, 46, 10.5), flags({remote: false})); await settle() }
    expect(counts.elevationModule + counts.imageModule).toBe(0)
    expect(e.calls.length + i.calls.length).toBe(0)
    expect(fetched).toBe(0)
    expect(controller.details.fine).toBeUndefined()
    expect(controller.details.day).toBeUndefined()
  } finally { globalThis.fetch = realFetch }
})

test('fine relief is sized to the screen, rises with zoom, cancels across levels and never publishes a stale window', async () => {
  const {controller, e} = setup()
  controller.update(view(7.5, 46, 10), flags()); await settle()
  controller.update(view(7.5, 46, 10), flags()); await settle()
  expect(e.calls.length).toBe(1)
  const [b1, w1, h1] = e.calls[0].args as [readonly number[], number, number]
  expect(w1).toBeLessThanOrEqual(1024)
  expect(b1[2] - b1[0]).toBeLessThanOrEqual(3)
  // Zoom in while the first is in flight: the first is aborted, a finer one starts.
  controller.update(view(7.5, 46, 11.2), flags({moving: true}))
  expect(e.calls[0].signal.aborted).toBe(true)
  controller.update(view(7.5, 46, 11.2), flags()); await settle()
  expect(e.calls.length).toBe(2)
  const [b2, w2] = e.calls[1].args as [readonly number[], number]
  expect(w2 / (b2[2] - b2[0])).toBeGreaterThan(w1 / (b1[2] - b1[0]))
  // The aborted one resolving late changes nothing.
  e.calls[0].resolve(elevationResult(w1, h1)); await settle()
  expect(controller.details.fine).toBeUndefined()
  const [, w, h] = e.calls[1].args as [unknown, number, number]
  e.calls[1].resolve(elevationResult(w, h)); await settle()
  expect(controller.details.fine?.width).toBe(w)
  expect(controller.stats().fineArcSeconds).toBeGreaterThan(0)
  // Zooming back out stays inside the finer window: no request.
  controller.update(view(7.5, 46, 10.9), flags()); await settle()
  expect(e.calls.length).toBe(2)
})

test('a result arriving during motion waits for the view to settle', async () => {
  const {controller, e} = setup()
  controller.update(view(7.5, 46, 10), flags()); await settle()
  controller.update(view(7.5, 46, 10), flags()); await settle()
  const [, w, h] = e.calls[0].args as [unknown, number, number]
  controller.update(view(7.51, 46, 10), flags({moving: true}))
  e.calls[0].resolve(elevationResult(w, h)); await settle()
  expect(controller.details.fine).toBeUndefined()
  controller.update(view(7.51, 46, 10), flags()); await settle()
  expect(controller.details.fine).toBeDefined()
  expect(e.calls.length).toBe(1)
})

test('failures back off and are reported; the canvas fallback downloads no imagery', async () => {
  const {controller, e, i} = setup()
  controller.update(view(7.5, 46, 10), flags({webgl: false})); await settle()
  controller.update(view(7.5, 46, 10), flags({webgl: false})); await settle()
  expect(i.calls.length).toBe(0)
  e.calls[0].reject(new Error('HTTP 503')); await settle()
  expect(controller.stats().errors.join()).toContain('HTTP 503')
  controller.update(view(7.5, 46, 10), flags({webgl: false})); await settle()
  expect(e.calls.length).toBe(1) // backing off
  clock += 5000
  controller.update(view(7.5, 46, 10), flags({webgl: false})); await settle()
  expect(e.calls.length).toBe(2)
})

test('imagery: day and night by the sun, sized to the screen, credited, summary only numbers and units', async () => {
  const {controller, i, e} = setup()
  // Sun overhead: day imagery only.
  const v = view(7.5, 46, 10, 'orthographic', {sun: [7.5, 20]})
  controller.update(v, flags()); await settle()
  controller.update(v, flags()); await settle()
  const modes = i.calls.map(c => c.args[3])
  expect(modes).toEqual(['day'])
  const [bounds, width] = i.calls[0].args as [readonly number[], number]
  expect(width).toBeLessThanOrEqual(1024)
  expect(bounds[2] - bounds[0]).toBeLessThanOrEqual(16)
  i.calls[0].resolve(imageResult(30.6))
  const [, w, h] = e.calls[0].args as [unknown, number, number]
  e.calls[0].resolve(elevationResult(w, h)); await settle()
  const s = controller.stats()
  expect(s.dayMetres).toBe(30.6)
  expect(s.credits).toContain('test imagery 30.6')
  expect(s.credits).toContain('Copernicus GLO-30 test')
  expect(s.credits.some(c => c.includes('ETOPO'))).toBe(true)
  expect(s.summary).toMatch(/^[\d.]+ ?(″|m|km)( · [\d.]+ ?(″|m|km))*$/)
  // Night side in natural mode: lights only.
  const n = setup()
  const nv = view(7.5, 46, 10, 'orthographic', {sun: [-172.5, 0]})
  n.controller.update(nv, flags()); await settle()
  n.controller.update(nv, flags()); await settle()
  expect(n.i.calls.map(c => c.args[3])).toEqual(['night'])
})

test('details keep their identity through continuous drawing', async () => {
  const {controller} = setup()
  controller.update(view(0, 0, 3), flags()); await settle()
  const first = controller.details
  for (let k = 0; k < 20; k++) controller.update(view(0, 0, 3), flags())
  expect(controller.details).toBe(first)
  expect(controller.details.hydro).toBe(first.hydro)
})

test('probe: fine relief with its source and real spacing, coarser local data where fine is missing, taps ask only locally', async () => {
  const {controller, e, h} = setup()
  expect(controller.probe(7.5, 46)).toBeUndefined()
  controller.update(view(7.5, 46, 10), flags()); await settle()
  controller.update(view(7.5, 46, 10), flags()); await settle()
  // Overview only: 600″, and the default probe asks nothing.
  const coarse = controller.probe(7.5, 46)!
  expect(coarse.arcSeconds).toBe(600)
  expect(coarse.spill).toBe(-3)
  expect(h.calls.request.length).toBe(0)
  controller.probe(7.5, 46, true)
  controller.probe(7.5, 46, true)
  expect(h.calls.request.length).toBe(1)
  const [bounds, w, hh] = e.calls[0].args as [readonly number[], number, number]
  e.calls[0].resolve(elevationResult(w, hh, true)); await settle()
  const fine = controller.probe(7.5, 46)!
  expect(fine.height).toBe(1234.5)
  expect(fine.source).toBe('Copernicus GLO-30 test')
  expect(fine.datum).toBe('EGM2008')
  expect(fine.arcSeconds).toBeGreaterThanOrEqual(1)
  expect(fine.spillArcSeconds).toBe(600)
  // A missing fine cell (first column) answers from hydro, labelled as such.
  const westEdge = controller.probe(bounds[0] + 1e-6, (bounds[1] + bounds[3]) / 2)!
  expect(westEdge.height).toBe(10)
  expect(westEdge.source).toContain('ETOPO')
  h.setFine(true)
  const tile = controller.probe(bounds[0] + 1e-6, (bounds[1] + bounds[3]) / 2, true)!
  expect(tile.arcSeconds).toBe(60)
  expect(tile.spill).toBe(Number.POSITIVE_INFINITY)
  expect(h.calls.request.length).toBe(1) // already at 60″: nothing more to fetch
})

test('drawCoasts: false while moving or incomplete; a pan inside the window asks nothing new', async () => {
  const {controller, c} = setup()
  const ctx = {} as CanvasRenderingContext2D
  const v = view(-5, 56, 8)
  controller.update(v, flags({coasts: true})); await settle()
  await until(() => { controller.update(v, flags({coasts: true})); return c.requests.length > 0 })
  controller.update(v, flags({coasts: true})); await settle()
  expect(c.requests.length).toBe(1)
  expect(controller.drawCoasts(ctx, projectionFor(v), {coasts: true, lakes: false})).toBe(true)
  expect(controller.stats().fineCoasts).toBe(true)
  expect(controller.stats().credits).toContain('GSHHG test')
  controller.update(view(-5.01, 56, 8), flags({coasts: true, moving: true}))
  expect(controller.drawCoasts(ctx, projectionFor(v), {coasts: true, lakes: false})).toBe(false)
  controller.update(view(-5.01, 56, 8), flags({coasts: true})); await settle()
  expect(c.requests.length).toBe(1)
  c.setCovers(false)
  expect(controller.drawCoasts(ctx, projectionFor(v), {coasts: true, lakes: false})).toBe(false)
  expect(controller.stats().fineCoasts).toBe(false)
})

test('dispose aborts work in flight and empties details', async () => {
  const {controller, e} = setup()
  controller.update(view(7.5, 46, 10), flags()); await settle()
  controller.update(view(7.5, 46, 10), flags()); await settle()
  controller.dispose()
  expect(e.calls[0].signal.aborted).toBe(true)
  expect(controller.details).toEqual({})
  controller.update(view(7.5, 46, 10), flags())
  expect(e.calls.length).toBe(1)
})

test('offline keeps what is shown and asks nothing; switching remote off drops remote layers at once', async () => {
  let up = true
  const {controller, e} = setup({online: () => up})
  controller.update(view(7.5, 46, 10), flags()); await settle()
  controller.update(view(7.5, 46, 10), flags()); await settle()
  const [, w, h] = e.calls[0].args as [unknown, number, number]
  e.calls[0].resolve(elevationResult(w, h)); await settle()
  expect(controller.details.fine).toBeDefined()
  up = false
  controller.update(view(9.5, 46, 10), flags()); await settle()
  controller.update(view(9.5, 46, 10), flags()); await settle()
  expect(e.calls.length).toBe(1)
  expect(controller.details.fine).toBeDefined()
  expect(controller.stats().errors).toEqual([])
  const before = controller.details
  controller.update(view(9.5, 46, 10), flags({remote: false}))
  expect(controller.details.fine).toBeUndefined()
  expect(controller.details).not.toBe(before)
  expect(controller.details.hydro).toBe(before.hydro)
  expect(controller.stats().credits.some(c => c.includes('Copernicus'))).toBe(false)
})

test('Equal Earth and Mercator views across the antimeridian get one window', async () => {
  for (const p of ['equal-earth', 'mercator'] as const) {
    const {controller, h} = setup()
    controller.update(view(-179.8, 65, 8, p), flags()); await settle()
    controller.update(view(-179.8, 65, 8, p), flags()); await settle()
    expect(h.calls.window.length).toBe(1)
    const [b] = h.calls.window[0].args as [readonly number[]]
    expect(b[0]).toBeLessThan(180)
    expect(b[2]).toBeGreaterThan(180)
    expect(containsWindow(b as never, [179.9, 64.9, 180.3, 65.1])).toBe(true)
  }
})

test('a view wider than a layer cap gets its capped window once, not again on every frame', async () => {
  const {controller, h} = setup()
  const v = view(-40, 82, 7)
  controller.update(v, flags({remote: false})); await settle()
  controller.update(v, flags({remote: false})); await settle()
  expect(h.calls.window.length).toBe(1)
  const [b] = h.calls.window[0].args as [readonly number[]]
  expect(b[2] - b[0]).toBeLessThanOrEqual(28)
  h.calls.window[0].resolve({...overviewWindow(), bounds: b as never}); await settle()
  const shown = controller.details.regional
  for (let k = 0; k < 5; k++) { controller.update(v, flags({remote: false})); await settle() }
  expect(h.calls.window.length).toBe(1)
  expect(controller.details.regional).toBe(shown)
})
