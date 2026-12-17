// Detail scheduling for the Earth page: turns the camera into the EarthDetails the renderer draws (earth.ts), from the
// modules that already own the data: hydro.ts (local 600″ overview and 60″ windows), fineElevation.ts (remote DEM),
// fineImage.ts (remote GIBS imagery) and fineCoasts.ts (local GSHHG shorelines). It owns only the decisions:
//
// - Windows follow what the projection actually puts on screen (inverted samples of the viewport, visible poles, the
//   shortest longitude arc so the antimeridian is one window), grown by a margin that adapts to each layer's limits.
// - Nothing large starts while the camera moves; after it has been still for `settleMs` each layer asks once for a
//   snapped window and keeps it while the view stays inside at the same level. A zoom past a level, or a pan off the
//   window, aborts the request in flight; a result whose request is no longer current is dropped, and one that lands
//   during motion waits for the view to settle before it is published.
// - Failures back off per layer (4 s doubling to 5 min) and are listed in stats().errors. With `remote: false` or the
//   browser offline no external source is contacted and remote layers are not shown; local hydro and coasts remain.
// - Remote modules load with dynamic import, so geotiff and the image decoder are not part of the first screen.
// - `details` keeps its identity until a layer changes, and every layer keeps the identity it was loaded with, so the
//   renderer uploads each one once.
// Basin zones are not scheduled here. Inputs from the data modules are never written.
import type {GeoProjection} from 'd3-geo'
import type {EarthDetails, EarthView} from './earth'
import {projectionFor} from './navigation'
import {createHydro, type Hydro, type HydroWindow} from './hydro'
import type {FineElevation, FineElevationResult} from './fineElevation'
import type {FineImage, FineImageMode, FineImageResult} from './fineImage'
import type {FineCoasts} from './fineCoasts'

export type DetailBounds = readonly [west: number, south: number, east: number, north: number]

export interface DetailFlags {
  /** The camera is being moved (drag, wheel, fling): only cancellations happen. */
  moving: boolean
  /** External sources (OpenTopography, NOAA, NASA GIBS) may be contacted. */
  remote: boolean
  coasts: boolean
  lakes: boolean
  /** The WebGL 2 renderer draws details; the Canvas fallback does not draw imagery. */
  webgl: boolean
}

export interface DetailProbe {
  /** Metres on `datum`. */
  height: number
  /** Lowest uniform sea level (metres, EGM2008) that reaches the cell through the ocean; Infinity where none does. */
  spill?: number
  /** Real spacing of the height: the coarser of the source raster and the window cell holding the point. */
  arcSeconds: number
  datum: string
  source: string
  spillArcSeconds?: number
}

export interface DetailStats {
  /** A request or a module load is in flight. */
  busy: boolean
  /** Attributions of every source now shown (published layers and the fine coasts last drawn). */
  credits: string[]
  /** Resolutions now shown, numbers and units only (elevation ″, day and night imagery m). */
  summary: string
  errors: string[]
  dayMetres?: number
  nightMetres?: number
  fineArcSeconds?: number
  regional: boolean
  fineCoasts: boolean
}

export interface DetailController {
  update(view: EarthView, flags: DetailFlags): void
  readonly details: EarthDetails
  drawCoasts(ctx: CanvasRenderingContext2D, projection: ReturnType<typeof projectionFor>, options: {coasts: boolean; lakes: boolean}): boolean
  probe(lon: number, lat: number, request?: boolean): DetailProbe | undefined
  stats(): DetailStats
  dispose(): void
}

export interface DetailControllerOptions {
  /** A shared hydro instance (not disposed here); by default one is made on the first update. */
  hydro?: Hydro
  fineElevation?: () => Promise<FineElevation>
  fineImage?: () => Promise<FineImage>
  fineCoasts?: (onChange: () => void) => Promise<FineCoasts>
  /** The d3 projection of a view; default navigation.ts's projectionFor (loaded with the first update). */
  project?: (view: EarthView) => GeoProjection
  now?: () => number
  /** Stillness before large requests start. Default 250 ms. */
  settleMs?: number
  /** Device pixels per CSS pixel used to size windows (clamped to 1..2). Default devicePixelRatio. */
  pixelRatio?: () => number
  /** Whether the browser reports a network. Default navigator.onLine. */
  online?: () => boolean
}

// ── limits ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Ground span (degrees of arc) under which each layer is scheduled, and the largest window each module accepts. */
export const DETAIL_LIMITS = {
  regional: {view: 24, window: 28},
  fine: {view: 3, window: 3, cells: 1024, perDegree: 4096},
  image: {view: 16, window: 16, cells: 1024},
  coasts: {view: 16, window: 16},
} as const
/** Imagery pixels per degree at which a window starts to beat the base maps (16k day tiles, 4k night) in the shader,
 * and the pixels per degree of the sources (Landsat WELD 30.6 m, VIIRS 489 m), rounded to powers of two. */
const IMAGE_LEVELS: Record<FineImageMode, {from: number, source: number}> = {
  day: {from: 64, source: 4096},
  night: {from: 16, source: 256},
}
const HYDRO_CREDIT = 'NOAA NCEI ETOPO 2022 v1 60″ ice surface, CC0-1.0, doi:10.25921/fd45-gt74; spill levels computed from it (assets/hydro)'
const HYDRO_SOURCE = 'NOAA NCEI ETOPO 2022 v1 60″ (assets/hydro)'
const HYDRO_DATUM = 'EGM2008'
const BACKOFF_MS = 4000, BACKOFF_MAX_MS = 300_000
const DEG = Math.PI / 180

// ── geometry (pure, exported for tests) ───────────────────────────────────────────────────────────────────────────

export interface ViewWindow {
  /** Edges of what is on screen; west in [-180, 180), east may exceed 180; a visible pole spans 360°. */
  bounds: DetailBounds
  /** The geographic point under the viewport centre (or the window middle when the centre is off the map). */
  center: readonly [number, number]
  /** Longitude span times the cosine of the latitude nearest the equator, or the latitude span: degrees of arc. */
  ground: number
  /** CSS pixels per degree of latitude at the centre. */
  pixelsPerDegree: number
}

const wrap = (lon: number) => lon - 360 * Math.floor((lon + 180) / 360)

/** What the projection shows in the viewport: inverted samples on a 17 × 13 grid (edges included) that project back
 * onto themselves, plus visible poles. Undefined when nothing of the planet is in view. */
export function viewWindow(projection: GeoProjection, width: number, height: number): ViewWindow | undefined {
  const invert = projection.invert
  if (!invert || !(width > 0) || !(height > 0)) return undefined
  const lons: number[] = []
  let south = Infinity, north = -Infinity
  const visible = (x: number, y: number): [number, number] | undefined => {
    const ll = invert([x, y])
    if (!ll || !Number.isFinite(ll[0]) || !Number.isFinite(ll[1])) return undefined
    const back = projection(ll)
    if (!back || Math.hypot(back[0] - x, back[1] - y) > 1) return undefined
    return ll
  }
  const NX = 16, NY = 12
  for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) {
    const ll = visible(i / NX * width, j / NY * height)
    if (!ll) continue
    lons.push(wrap(ll[0]))
    south = Math.min(south, ll[1]); north = Math.max(north, ll[1])
  }
  // A pole on screen: it projects inside the viewport and inverts back to itself (a far-side pole inverts elsewhere).
  const poles = [90, -90].filter(lat => {
    const p = projection([0, lat])
    if (!p || !(p[0] >= 0 && p[0] <= width && p[1] >= 0 && p[1] <= height)) return false
    const ll = invert(p)
    return !!ll && Math.abs(ll[1] - lat) < 1e-6
  })
  if (!lons.length && !poles.length) return undefined
  if (poles.includes(90)) north = 90
  if (poles.includes(-90)) south = -90
  if (!lons.length) lons.push(0)
  // The shortest arc holding every sample: everything but the widest gap between neighbouring longitudes.
  const sorted = [...lons].sort((a, b) => a - b)
  let gap = sorted[0] + 360 - sorted[sorted.length - 1], west = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    const g = sorted[i] - sorted[i - 1]
    if (g > gap) { gap = g; west = sorted[i] }
  }
  let east = west + 360 - gap
  if (poles.length || east - west > 300) { west = -180; east = 180 }
  if (sorted.length === 1 && !poles.length) east = west + 1e-6
  const c = visible(width / 2, height / 2)
  let center: [number, number]
  if (c) {
    let lon = wrap(c[0])
    if (lon < west) lon += 360
    center = [lon, c[1]]
  } else center = [(west + east) / 2, (south + north) / 2]
  const nearest = south <= 0 && north >= 0 ? 0 : Math.min(Math.abs(south), Math.abs(north))
  const ground = Math.max(north - south, (east - west) * Math.cos(nearest * DEG))
  // Scale at the centre from a small north step (all three maps are locally uniform there to well under 1 %).
  const lat0 = Math.max(-89.9, Math.min(89.9, center[1]))
  const a = projection([center[0], lat0 - .005]), b = projection([center[0], lat0 + .005])
  const pixelsPerDegree = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) / .01 : 0
  return {bounds: [west, south, east, north], center, ground, pixelsPerDegree}
}

export interface WindowPlan {
  bounds: DetailBounds
  /** Cells per degree (0 when the layer has no grid of its own). */
  perDegree: number
  width: number
  height: number
}

/** Resolution levels are quarter octaves, so a level key is stable while the zoom moves within one. */
const levelUp = (v: number) => 2 ** (Math.ceil(4 * Math.log2(v) - 1e-9) / 4)
const levelDown = (v: number) => 2 ** (Math.floor(4 * Math.log2(v) + 1e-9) / 4)

/**
 * A window around `view` for one layer: at most `cap` degrees each way and `cells` cells each way. `perDegree` is the
 * quarter-octave level at or above `want` (never past `finest`), lowered when needed so the window still holds the view
 * with a quarter of its size to spare. The margin adapts to the room left (up to half the view on each side). Edges snap
 * outward to a power-of-two degree grid, trimmed back on the side with slack when that overflows the room, so a pan
 * within the margin maps to the same window. Undefined if nothing fits.
 */
export function planWindow(view: ViewWindow, cap: number, want = 0, cells = Infinity, finest = Infinity): WindowPlan | undefined {
  const [w0, s0, e0, n0] = view.bounds
  const lonSpan = Math.min(e0 - w0, 360), latSpan = n0 - s0
  let perDegree = 0
  if (want > 0) {
    perDegree = Math.min(levelUp(want), finest)
    const fit = cells / Math.min(Math.max(lonSpan, latSpan) * 1.25, cap)
    if (perDegree > fit) perDegree = levelDown(fit)
    if (!(perDegree >= 1 / 64)) return undefined
  }
  const room = Math.min(cap, perDegree > 0 ? cells / perDegree : Infinity)
  const step = 2 ** Math.floor(Math.log2(Math.max(Math.min(lonSpan, latSpan, room) / 8, 1 / 4096)))
  const axis = (lo: number, hi: number, centre: number, min: number, max: number): [number, number] => {
    const span = hi - lo
    if (span >= room) {
      // The view is wider than the layer: the full room around the centre.
      const c = Math.round(centre / step) * step
      lo = c - room / 2; hi = c + room / 2
    } else {
      const margin = Math.min(span / 2, (room - span) / 2)
      let a = Math.floor((lo - margin) / step) * step, b = Math.ceil((hi + margin) / step) * step
      while (b - a > room + 1e-9) {
        if (lo - a >= b - hi && a + step <= lo) a += step
        else if (b - step >= hi) b -= step
        else if (a + step <= lo) a += step
        else { a = lo - margin; b = hi + margin; break }
      }
      lo = a; hi = b
    }
    if (lo < min) { hi = Math.min(max, hi + (min - lo)); lo = min }
    if (hi > max) { lo = Math.max(min, lo - (hi - max)); hi = max }
    return [lo, hi]
  }
  let [west, east] = axis(w0, w0 + lonSpan, view.center[0], -Infinity, Infinity)
  const [south, north] = axis(s0, n0, view.center[1], -90, 90)
  const shift = 360 * Math.floor((west + 180) / 360)
  west -= shift; east -= shift
  if (!(east > west) || !(north > south)) return undefined
  const width = perDegree > 0 ? Math.max(2, Math.min(cells, Math.ceil((east - west) * perDegree - 1e-9))) : 0
  const height = perDegree > 0 ? Math.max(2, Math.min(cells, Math.ceil((north - south) * perDegree - 1e-9))) : 0
  return {bounds: [west, south, east, north], perDegree, width, height}
}

/** Whether `outer` holds all of `inner` (longitudes compared on the circle). */
export function containsWindow(outer: DetailBounds, inner: DetailBounds, eps = 1e-9): boolean {
  if (inner[1] < outer[1] - eps || inner[3] > outer[3] + eps) return false
  if (outer[2] - outer[0] >= 360 - eps) return true
  let w = inner[0] - outer[0]
  w -= 360 * Math.floor(w / 360)
  if (w > 360 - eps) w = 0
  return outer[0] + w + (inner[2] - inner[0]) <= outer[2] + eps
}

/** Whether two windows share any area. */
export function overlapsWindow(a: DetailBounds, b: DetailBounds): boolean {
  if (a[3] <= b[1] || b[3] <= a[1]) return false
  if (a[2] - a[0] >= 360 || b[2] - b[0] >= 360) return true
  let d = b[0] - a[0]
  d -= 360 * Math.floor(d / 360)
  return d < a[2] - a[0] || d + (b[2] - b[0]) > 360
}

/** Cosine of the sun's zenith angle at a point. */
function sunHeight(sun: readonly [number, number], lon: number, lat: number): number {
  return Math.sin(lat * DEG) * Math.sin(sun[1] * DEG) + Math.cos(lat * DEG) * Math.cos(sun[1] * DEG) * Math.cos((lon - sun[0]) * DEG)
}

/** Whether the shader would show daylight or night lights somewhere in a window (corners, edge midpoints, centre). */
export function windowLight(bounds: DetailBounds, sun: readonly [number, number]): {day: boolean, night: boolean} {
  let day = false, night = false
  for (const fx of [0, .5, 1]) for (const fy of [0, .5, 1]) {
    const mu = sunHeight(sun, bounds[0] + fx * (bounds[2] - bounds[0]), bounds[1] + fy * (bounds[3] - bounds[1]))
    if (mu > -.1) day = true
    if (mu < .03) night = true
  }
  return {day, night}
}

// ── controller ─────────────────────────────────────────────────────────────────────────────────────────────────────

type LayerId = 'overview' | 'regional' | 'fine' | 'day' | 'night'
type ModuleId = 'fine' | 'image' | 'coasts'

interface Pending { plan: WindowPlan, controller: AbortController }
interface Layer<T> {
  pending?: Pending
  /** Loaded while the camera moved; published once it settles if it still serves the view. */
  held?: {plan: WindowPlan, value: T}
  shown?: {plan: WindowPlan, value: T}
  failures: number
  retryAt: number
  error?: string
  /** The window that failed last, kept from retrying before `retryAt`. */
  failedKey?: string
}

const newLayer = <T>(): Layer<T> => ({failures: 0, retryAt: 0})
const keyOf = (plan: WindowPlan) => `${plan.bounds.map(v => +v.toFixed(9)).join(',')}@${plan.perDegree}`
const isAbort = (error: unknown) => (error as {name?: string})?.name === 'AbortError'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const backoff = (failures: number) => Math.min(BACKOFF_MAX_MS, BACKOFF_MS * 2 ** Math.max(0, failures - 1))

interface FineValue { result: FineElevationResult, grid: NonNullable<EarthDetails['fine']> }
interface ImageValue { result: FineImageResult, grid: NonNullable<EarthDetails['day']> }

export function createDetailController(onChange: () => void, options: DetailControllerOptions = {}): DetailController {
  const now = options.now ?? (() => Date.now())
  const settleMs = options.settleMs ?? 250
  const project = options.project ?? projectionFor
  const ratio = () => Math.max(1, Math.min(2, options.pixelRatio?.() ?? (globalThis as {devicePixelRatio?: number}).devicePixelRatio ?? 1))
  const online = options.online ?? (() => (globalThis.navigator as Navigator | undefined)?.onLine !== false)

  let disposed = false
  let hydro: Hydro | undefined = options.hydro
  const ownsHydro = !options.hydro
  let elevation: FineElevation | undefined, image: FineImage | undefined, coasts: FineCoasts | undefined
  let levelFor: ((bounds: DetailBounds) => string) | undefined
  const loading = new Set<ModuleId>()
  const moduleFailures: Partial<Record<ModuleId, {error: string, retryAt: number, failures: number}>> = {}

  const layers = {
    overview: newLayer<HydroWindow>(),
    regional: newLayer<HydroWindow>(),
    fine: newLayer<FineValue>(),
    day: newLayer<ImageValue>(),
    night: newLayer<ImageValue>(),
  }
  let overviewLoading = false
  const coast = {key: undefined as string | undefined, level: undefined as string | undefined, bounds: undefined as DetailBounds | undefined,
    drawn: false, failures: 0, retryAt: 0, seenError: false, error: undefined as string | undefined}
  let details: EarthDetails = Object.freeze({})
  let last: {view: EarthView, flags: DetailFlags, window?: ViewWindow, key: string} | undefined
  let stillSince: number | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const probing = new Set<string>()

  function later(ms: number, task: () => void) {
    const t = setTimeout(() => { timers.delete(t); if (!disposed) task() }, Math.max(0, ms))
    timers.add(t)
    return t
  }
  const notify = () => { if (!disposed) onChange() }
  const onOnline = () => run()
  const events = globalThis as {addEventListener?: (type: string, f: () => void) => void, removeEventListener?: (type: string, f: () => void) => void}
  events.addEventListener?.('online', onOnline)

  // ── publication ──
  function rebuild(): boolean {
    const next: EarthDetails = {}
    if (layers.overview.shown) next.hydro = layers.overview.shown.value
    if (layers.regional.shown) next.regional = layers.regional.shown.value
    if (layers.fine.shown) next.fine = layers.fine.shown.value.grid
    if (layers.day.shown) next.day = layers.day.shown.value.grid
    if (layers.night.shown) next.night = layers.night.shown.value.grid
    if ((['hydro', 'regional', 'fine', 'day', 'night'] as const).every(k => next[k] === details[k])) return false
    details = Object.freeze(next)
    return true
  }
  function show<T>(layer: Layer<T>, value: {plan: WindowPlan, value: T} | undefined) {
    layer.shown = value
    layer.held = undefined
    if (rebuild()) notify()
  }
  function cancel(layer: Layer<unknown>) {
    layer.pending?.controller.abort()
    layer.pending = undefined
  }
  function drop(layer: Layer<unknown>) {
    cancel(layer)
    layer.held = undefined
    if (layer.shown) show(layer, undefined)
  }
  function fail(layer: Layer<unknown>, key: string, name: string, error: unknown) {
    layer.failures++
    layer.failedKey = key
    layer.error = `${name}: ${message(error)}`
    const wait = backoff(layer.failures)
    layer.retryAt = now() + wait
    later(wait + 1, run)
    notify()
  }

  /** Start a request for `plan` unless the shown, held or pending window already serves the view. */
  function want<T>(layer: Layer<T>, name: string, plan: WindowPlan, view: DetailBounds, remote: boolean,
                   load: (signal: AbortSignal) => Promise<T | undefined>) {
    const key = keyOf(plan)
    // The same window, or one at least as fine that holds the view. (A view wider than the layer's cap is never held:
    // the key comparison is what stops it from asking again.)
    const serves = (p: WindowPlan) => keyOf(p) === key || p.perDegree >= plan.perDegree && containsWindow(p.bounds, view)
    if (layer.shown && serves(layer.shown.plan)) { cancel(layer); layer.held = undefined; return }
    if (layer.held && serves(layer.held.plan)) { cancel(layer); show(layer, layer.held); return }
    layer.held = undefined
    if (layer.pending && serves(layer.pending.plan)) return
    if (layer.failedKey === key && now() < layer.retryAt) return
    cancel(layer)
    if (remote && !online()) return // offline: what is shown stays, nothing is asked
    const controller = new AbortController()
    const pending: Pending = {plan, controller}
    layer.pending = pending
    load(controller.signal).then(value => {
      if (disposed || layer.pending !== pending) return // superseded: never published
      layer.pending = undefined
      layer.failures = 0; layer.error = undefined; layer.failedKey = undefined
      if (value === undefined) { notify(); return }
      if (last?.flags.moving) { layer.held = {plan, value}; notify(); return }
      show(layer, {plan, value})
    }, error => {
      if (disposed || layer.pending !== pending) return
      layer.pending = undefined
      if (isAbort(error) || controller.signal.aborted) return
      fail(layer, key, name, error)
    })
  }

  /** While the camera moves: abort work that no longer fits the view (another level, or off its window). */
  function prune<T>(layer: Layer<T>, plan: WindowPlan | undefined, view: DetailBounds) {
    const p = layer.pending
    if (p && (!plan || p.plan.perDegree !== plan.perDegree || !overlapsWindow(p.plan.bounds, view))) cancel(layer)
    const h = layer.held
    if (h && (!plan || h.plan.perDegree < plan.perDegree || !overlapsWindow(h.plan.bounds, view))) layer.held = undefined
  }

  // ── modules (dynamic import: geotiff and the image decoder stay out of the first screen) ──
  function module<T>(id: ModuleId, load: () => Promise<T>, set: (value: T) => void) {
    const failed = moduleFailures[id]
    if (loading.has(id) || failed && now() < failed.retryAt) return
    loading.add(id)
    load().then(value => {
      loading.delete(id)
      if (disposed) { (value as {dispose?: () => void}).dispose?.(); return }
      delete moduleFailures[id]
      set(value)
      run()
      notify()
    }, error => {
      loading.delete(id)
      if (disposed) return
      const failures = (moduleFailures[id]?.failures ?? 0) + 1
      const wait = backoff(failures)
      moduleFailures[id] = {error: `${id} module: ${message(error)}`, retryAt: now() + wait, failures}
      later(wait + 1, run)
      notify()
    })
  }
  const needElevation = () => module('fine', options.fineElevation ?? (async () => (await import('./fineElevation')).createFineElevation()), v => { elevation = v })
  const needImage = () => module('image', options.fineImage ?? (async () => (await import('./fineImage')).createFineImage()), v => { image = v })
  const needCoasts = () => module('coasts', async () => {
    const mod = await import('./fineCoasts')
    levelFor = mod.levelFor
    return options.fineCoasts ? options.fineCoasts(notify) : mod.createFineCoasts(notify)
  }, v => { coasts = v })

  // ── hydro overview: local, first ──
  function overview() {
    hydro ??= createHydro(() => { run(); notify() })
    const h = hydro, loaded = h.overview
    if (loaded) {
      if (layers.overview.shown?.value !== loaded) show(layers.overview, {plan: {bounds: [-180, -90, 180, 90], perDegree: 6, width: 0, height: 0}, value: loaded})
      return
    }
    if (layers.overview.shown) { show(layers.overview, undefined); drop(layers.regional) } // the assets changed under the page
    if (overviewLoading || now() < layers.overview.retryAt) return
    overviewLoading = true
    h.load().then(() => {
      overviewLoading = false
      if (disposed) return
      layers.overview.failures = 0; layers.overview.error = undefined
      run()
    }, error => {
      overviewLoading = false
      if (disposed || isAbort(error)) return
      fail(layers.overview, 'overview', 'hydro overview', error)
    })
  }

  // ── fine coasts: the module fetches and verifies its own tiles; here only the window is chosen ──
  function shorelines(win: ViewWindow | undefined, flags: DetailFlags) {
    if (!(flags.coasts || flags.lakes) || !win || win.ground > DETAIL_LIMITS.coasts.view) return
    if (!coasts || !levelFor) { needCoasts(); return }
    const plan = planWindow(win, DETAIL_LIMITS.coasts.window)
    if (!plan) return
    const status = coasts.stats().status
    if (status === 'error') {
      if (!coast.seenError) {
        coast.seenError = true
        coast.failures++
        coast.error = coasts.stats().error
        coast.retryAt = now() + backoff(coast.failures)
        coast.key = undefined
        later(coast.retryAt - now() + 1, run)
      }
      if (now() < coast.retryAt) return
    }
    const level = levelFor(plan.bounds)
    const covered = coast.bounds && containsWindow(coast.bounds, win.bounds) && (coast.level === level || coast.level === 'f')
    if (covered && coast.key) return
    const key = keyOf(plan)
    if (key === coast.key) return
    coast.key = key; coast.bounds = plan.bounds; coast.level = level; coast.seenError = false
    try { coasts.request(plan.bounds) } catch (error) { coast.error = message(error) }
  }

  // ── the plan for the current view ──
  function run() {
    if (disposed || !last) return
    overview()
    const {view, flags, window: win} = last
    const still = !flags.moving && stillSince !== undefined && now() - stillSince >= settleMs
    const px = win ? win.pixelsPerDegree * ratio() : 0
    // Remote off: remote layers go at once. Without WebGL nothing draws imagery, so none is kept.
    if (!flags.remote) for (const id of ['fine', 'day', 'night'] as const) drop(layers[id])
    if (!flags.webgl) for (const id of ['day', 'night'] as const) drop(layers[id])

    const regional = win && win.ground <= DETAIL_LIMITS.regional.view ? planWindow(win, DETAIL_LIMITS.regional.window) : undefined
    const fine = flags.remote && win && win.ground <= DETAIL_LIMITS.fine.view
      ? planWindow(win, DETAIL_LIMITS.fine.window, px, DETAIL_LIMITS.fine.cells, DETAIL_LIMITS.fine.perDegree) : undefined
    const imagery = (mode: FineImageMode) => {
      if (!flags.remote || !flags.webgl || !win || win.ground > DETAIL_LIMITS.image.view) return undefined
      if (mode === 'day' ? view.mode === 'night' : view.mode !== 'night' && view.mode !== 'natural') return undefined
      const level = IMAGE_LEVELS[mode]
      if (px < level.from) return undefined
      const plan = planWindow(win, DETAIL_LIMITS.image.window, px, DETAIL_LIMITS.image.cells, level.source)
      if (!plan || plan.perDegree < level.from) return undefined
      if (view.lighting && view.mode === 'natural') {
        const light = windowLight(plan.bounds, view.sun)
        if (mode === 'night' ? !light.night : !light.day) return undefined
      }
      return plan
    }
    const day = imagery('day'), night = imagery('night')

    if (!still) {
      if (win) {
        prune(layers.regional, regional, win.bounds)
        prune(layers.fine, fine, win.bounds)
        prune(layers.day, day, win.bounds)
        prune(layers.night, night, win.bounds)
      }
      return
    }
    if (!win) return
    const vb = win.bounds
    // Settled: release what the view no longer uses, ask for what it does.
    if (!regional) drop(layers.regional)
    else if (hydro?.overview || layers.regional.shown) want(layers.regional, 'regional hydro', regional, vb, false, signal => hydro!.window(regional.bounds, signal))
    if (!fine) drop(layers.fine)
    else if (!elevation) needElevation()
    else {
      const source = elevation
      want(layers.fine, 'fine elevation', fine, vb, true, async signal => {
        const result = await source.load(fine.bounds, fine.width, fine.height, signal)
        if (result.missing >= fine.width * fine.height) return undefined
        return {result, grid: {bounds: fine.bounds, width: fine.width, height: fine.height, values: result.values}}
      })
    }
    for (const [mode, plan] of [['day', day], ['night', night]] as const) {
      if (!plan) { drop(layers[mode]); continue }
      if (!image) { needImage(); continue }
      const source = image
      want(layers[mode], `${mode} imagery`, plan, vb, true, async signal => {
        const result = await source.load(plan.bounds, plan.width, plan.height, mode, signal)
        if (!(result.coverage > 0)) return undefined // GIBS holds nothing here: the base map stays
        return {result, grid: {bounds: plan.bounds, image: result.image}}
      })
    }
    shorelines(win, flags)
  }

  const viewKey = (v: EarthView) => `${v.projection}|${v.width}|${v.height}|${v.longitude}|${v.latitude}|${v.zoom}`

  return {
    update(view, flags) {
      if (disposed) return
      const key = viewKey(view)
      const changed = !last || last.key !== key
      if (flags.moving) stillSince = undefined
      else if (stillSince === undefined || changed) stillSince = now()
      const window = changed || !last ? viewWindow(project(view), view.width, view.height) : last.window
      last = {view, flags: {...flags}, window, key}
      run()
      if (stillSince !== undefined && now() - stillSince < settleMs) {
        if (settleTimer !== undefined) { clearTimeout(settleTimer); timers.delete(settleTimer) }
        settleTimer = later(settleMs - (now() - stillSince) + 1, () => { settleTimer = undefined; run() })
      }
    },
    get details() { return details },
    drawCoasts(ctx, projection, opts) {
      coast.drawn = false
      if (disposed || !coasts || !last || last.flags.moving || !(opts.coasts || opts.lakes)) return false
      coast.drawn = coasts.draw(ctx, projection, opts)
      return coast.drawn
    },
    probe(lon, lat, request = false) {
      if (disposed || !Number.isFinite(lon) || !Number.isFinite(lat) || lat < -90 || lat > 90) return undefined
      const h = hydro?.sample(lon, lat)
      if (request && hydro && (!h || h.arcSeconds > 60)) {
        // Only the local 60″ tile of the point; repeated taps on the same cell join one request.
        const cell = `${Math.floor(lon * 60)},${Math.floor(lat * 60)}`
        if (!probing.has(cell)) { probing.add(cell); hydro.request(lon, lat); later(2000, () => probing.delete(cell)) }
      }
      const spill: Pick<DetailProbe, 'spill' | 'spillArcSeconds'> = h ? {spill: h.spill, spillArcSeconds: h.arcSeconds} : {}
      const f = layers.fine.shown?.value
      if (f) {
        const [west, south, east, north] = f.grid.bounds
        let dx = lon - west
        dx -= 360 * Math.floor(dx / 360)
        const fx = dx / (east - west), fy = (north - lat) / (north - south)
        if (fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1) {
          const x = Math.min(f.grid.width - 1, Math.floor(fx * f.grid.width)), y = Math.min(f.grid.height - 1, Math.floor(fy * f.grid.height))
          const i = y * f.grid.width + x, value = f.grid.values[i], layer = f.result.layers[f.result.sourceIndex[i]]
          // A missing cell (NaN, no source) is not a height: the coarser local grid answers instead.
          if (Number.isFinite(value) && layer) {
            const cell = (north - south) / f.grid.height * 3600
            return {height: value, arcSeconds: Math.max(layer.arcSeconds[1], cell), datum: layer.datum, source: layer.source, ...spill}
          }
        }
      }
      if (!h) return undefined
      return {height: h.height, arcSeconds: h.arcSeconds, datum: HYDRO_DATUM, source: HYDRO_SOURCE, ...spill}
    },
    stats() {
      const credits = new Set<string>()
      const shown = <K extends LayerId>(id: K) => layers[id].shown as Layer<unknown>['shown'] | undefined
      if (shown('overview') || shown('regional')) credits.add(HYDRO_CREDIT)
      const fineValue = layers.fine.shown?.value, dayValue = layers.day.shown?.value, nightValue = layers.night.shown?.value
      for (const s of fineValue?.result.sources ?? []) credits.add(s)
      if (dayValue) credits.add(dayValue.result.credit)
      if (nightValue) credits.add(nightValue.result.credit)
      const coastStats = coasts?.stats()
      if (coast.drawn && coastStats) credits.add(coastStats.credit)
      const fineArcSeconds = fineValue && Number.isFinite(fineValue.result.arcSeconds)
        ? Math.max(fineValue.result.arcSeconds, (fineValue.grid.bounds[3] - fineValue.grid.bounds[1]) / fineValue.grid.height * 3600) : undefined
      const dayMetres = dayValue?.result.metres, nightMetres = nightValue?.result.metres
      const hydroArc = shown('regional') ? 60 : shown('overview') ? 600 : undefined
      const num = (v: number) => v >= 100 ? String(Math.round(v)) : String(+v.toPrecision(2))
      const metres = (m: number) => m >= 1000 ? `${num(m / 1000)} km` : `${num(m)} m`
      const parts: string[] = []
      if (fineArcSeconds !== undefined) parts.push(`${num(fineArcSeconds)}″`)
      if (hydroArc !== undefined) parts.push(`${hydroArc}″`)
      if (dayMetres !== undefined) parts.push(metres(dayMetres))
      if (nightMetres !== undefined) parts.push(metres(nightMetres))
      const errors: string[] = []
      for (const layer of Object.values(layers)) if (layer.error) errors.push(layer.error)
      for (const m of Object.values(moduleFailures)) if (m) errors.push(m.error)
      const coastError = coastStats?.status === 'error' ? coastStats.error : coast.error
      if (coastError) errors.push(`coasts: ${coastError}`)
      const busy = overviewLoading || loading.size > 0 || Object.values(layers).some(l => l.pending) || coastStats?.status === 'loading'
      return {
        busy, credits: [...credits], summary: parts.join(' · '), errors,
        ...(dayMetres !== undefined ? {dayMetres} : {}), ...(nightMetres !== undefined ? {nightMetres} : {}),
        ...(fineArcSeconds !== undefined ? {fineArcSeconds} : {}),
        regional: !!shown('regional'), fineCoasts: coast.drawn,
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      events.removeEventListener?.('online', onOnline)
      for (const layer of Object.values(layers)) cancel(layer as Layer<unknown>)
      for (const t of timers) clearTimeout(t)
      timers.clear()
      image?.dispose(); elevation?.clear(); coasts?.dispose()
      if (ownsHydro) hydro?.dispose()
      details = Object.freeze({})
    },
  }
}
