// The Canvas renderer's reading of the Earth details that decide where the sea is: the hydro overview (600″), the
// regional 60″ window and the authored basin zones the page passes in EarthDetails. It is the CPU twin of the detail
// shader's `detailGround`, `seaShare` and `basinZone` (earthDetailShader.ts), with the same cell convention, the same
// antimeridian wrap, the same fallback on missing cells and the same feather of the regional window into the
// overview. The fine DEM and the fine imagery are not read here (CANVAS_EARTH_LIMITS: 'detail-tiles').
//
// Nothing is copied: a frame holds references to the page's arrays while the page passes them, validated once per
// object (the arrays are never written), and drops them as soon as the page stops passing them. Sampling allocates
// nothing; it writes into one reused HydroGround.
import {checkGrid, checkHydro, HYDRO_NODATA, HYDRO_UNREACHED, type DetailBounds, type EarthDetails} from './earthDetail'
import type {HydroWindow} from './hydro'

/** One validated hydro window, its edges unpacked for the inner loop. */
export interface HydroGrid {
  readonly source: HydroWindow
  readonly west: number, south: number, span: number, north: number, height: number, width: number, latSpan: number
  /** A whole-globe grid: columns wrap instead of clamping, and the edge feather does not apply. */
  readonly wraps: boolean
  readonly heights: Int16Array, spill: Int16Array
}

export interface BasinGrid {
  readonly source: NonNullable<EarthDetails['basin']>
  readonly west: number, span: number, north: number, latSpan: number, width: number, height: number
  readonly zones: Uint8Array
  /** Levels of zones 1 and 2 in metres; a non-finite level reads as 0, as in the WebGL renderer. */
  readonly levels: readonly [number, number]
}

/** What one render reads: present layers only. */
export interface HydroFrame {
  overview?: HydroGrid
  regional?: HydroGrid
  basin?: BasinGrid
}

/** One point's ground, written by `hydroGround`. */
export interface HydroGround {
  /** Height in metres (bilinear, feathered), valid when `level` > 0. */
  h: number
  /** 0 none, 1 overview, 2 regional window. */
  level: number
  /** 1 when the four spill levels below hold a grid's cells. */
  hasSpill: number
  /** Spill of the four cells (north-west, north-east, south-west, south-east); missing and unreached are 32767. */
  s0: number, s1: number, s2: number, s3: number
  /** Bilinear weights between them. */
  fx: number, fy: number
  /** Authored basin zone: 0 the ocean rule, 1 or 2 its own level. */
  zone: number
}

export type HydroLayer = 'hydro' | 'regional' | 'basin'

export interface CanvasHydroStats {
  overview: boolean
  regional: boolean
  basin: boolean
  /** Inputs refused, with the reason; a refused layer draws as if absent. */
  rejected: Partial<Record<HydroLayer, string>>
}

export const newGround = (): HydroGround => ({h: 0, level: 0, hasSpill: 0, s0: 0, s1: 0, s2: 0, s3: 0, fx: 0, fy: 0, zone: 0})

const UNREACHED = HYDRO_UNREACHED

function gridOf(w: HydroWindow): HydroGrid {
  const [west, south, east, north] = w.bounds
  return {source: w, west, south, span: east - west, north, latSpan: north - south, width: w.width, height: w.height,
    wraps: east - west >= 360, heights: w.heights, spill: w.spill}
}

/**
 * The per-render cache of validated layers. `update(details)` returns the frame for this render; the same objects
 * passed again cost three comparisons, a new object is validated once, a refused one is reported once.
 */
export function createCanvasHydro(warn: (message: string) => void = m => console.warn(m)) {
  const held: Partial<Record<HydroLayer, {input: object, value?: HydroGrid | BasinGrid}>> = {}
  const rejected: Partial<Record<HydroLayer, string>> = {}
  const frame: HydroFrame = {}

  function hold<T extends HydroGrid | BasinGrid>(layer: HydroLayer, input: object | undefined, make: () => T | string): T | undefined {
    if (!input) { delete held[layer]; delete rejected[layer]; return undefined }
    const h = held[layer]
    if (h && h.input === input) return h.value as T | undefined
    const made = make()
    if (typeof made === 'string') {
      if (rejected[layer] !== made) warn(`Canvas Earth ${layer} refused: ${made}`)
      rejected[layer] = made
      held[layer] = {input}
      return undefined
    }
    delete rejected[layer]
    held[layer] = {input, value: made}
    return made
  }

  function hydroWindow(w: HydroWindow) {
    // Shape only: the WebGL renderer's texture limit has no CPU equivalent, the arrays are read in place.
    return checkHydro(w, Infinity) || gridOf(w)
  }

  function basinOf(b: NonNullable<EarthDetails['basin']>): BasinGrid | string {
    const why = checkGrid(b, b.zones, Infinity) || (!(b.zones instanceof Uint8Array) ? 'zones must be Uint8Array'
      : !b.levels || b.levels.length !== 2 ? 'levels must hold two numbers' : '')
    if (why) return why
    const [west, south, east, north] = b.bounds as DetailBounds
    const l0 = Number(b.levels[0]), l1 = Number(b.levels[1])
    return {source: b, west, span: east - west, north, latSpan: north - south, width: b.width, height: b.height, zones: b.zones,
      levels: [Number.isFinite(l0) ? l0 : 0, Number.isFinite(l1) ? l1 : 0]}
  }

  return {
    update(details: EarthDetails | undefined): HydroFrame | undefined {
      const d = details && typeof details === 'object' ? details : undefined
      frame.overview = hold('hydro', d?.hydro, () => hydroWindow(d!.hydro!))
      frame.regional = hold('regional', d?.regional, () => hydroWindow(d!.regional!))
      const b = d?.basin
      // Levels are part of the scenario and may change while the zone grid stays the same object.
      if (b && held.basin?.input === b && held.basin.value) {
        const v = held.basin.value as BasinGrid, l0 = Number(b.levels?.[0]), l1 = Number(b.levels?.[1])
        if ((Number.isFinite(l0) ? l0 : 0) !== v.levels[0] || (Number.isFinite(l1) ? l1 : 0) !== v.levels[1]) delete held.basin
      }
      frame.basin = hold('basin', b, () => basinOf(b!))
      return frame.overview || frame.regional || frame.basin ? frame : undefined
    },
    stats(): CanvasHydroStats {
      return {overview: !!held.hydro?.value, regional: !!held.regional?.value, basin: !!held.basin?.value, rejected: {...rejected}}
    },
    clear() {
      for (const k of Object.keys(held) as HydroLayer[]) delete held[k]
      for (const k of Object.keys(rejected) as HydroLayer[]) delete rejected[k]
      frame.overview = frame.regional = frame.basin = undefined
    },
  }
}

// ── sampling, the shader's detailGround on the CPU ───────────────────────────────────────────────────────────────────
let cx = 0, cy = 0
/** Cell coordinates of a point in a grid (x east, y south, centres at .5); false outside it. Writes cx, cy. */
function cell(west: number, span: number, north: number, latSpan: number, width: number, height: number, lon: number, lat: number): boolean {
  let dx = lon - west
  dx -= 360 * Math.floor(dx / 360)
  const fx = dx / span, fy = (north - lat) / latSpan
  cx = fx * width; cy = fy * height
  return fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1
}

let gh = 0, g0 = 0, g1 = 0, g2 = 0, g3 = 0, gfx = 0, gfy = 0
const spillOf = (s: number) => s === HYDRO_NODATA ? UNREACHED : s
function index(g: HydroGrid, x: number, y: number) {
  const w = g.width
  if (g.wraps) { x = x < 0 ? x + w : x >= w ? x - w : x } else x = x < 0 ? 0 : x >= w ? w - 1 : x
  y = y < 0 ? 0 : y >= g.height ? g.height - 1 : y
  return y * w + x
}
/** The shader's hydroAt: bilinear height and the four spill levels around (cx, cy); false if any height is missing. */
function hydroAt(g: HydroGrid): boolean {
  const qx = cx - .5, qy = cy - .5, ix = Math.floor(qx), iy = Math.floor(qy)
  gfx = qx - ix; gfy = qy - iy
  const a = index(g, ix, iy), b = index(g, ix + 1, iy), c = index(g, ix, iy + 1), e = index(g, ix + 1, iy + 1)
  const H = g.heights, ha = H[a], hb = H[b], hc = H[c], he = H[e]
  if (ha === HYDRO_NODATA || hb === HYDRO_NODATA || hc === HYDRO_NODATA || he === HYDRO_NODATA) return false
  gh = (ha + (hb - ha) * gfx) * (1 - gfy) + (hc + (he - hc) * gfx) * gfy
  const S = g.spill
  g0 = spillOf(S[a]); g1 = spillOf(S[b]); g2 = spillOf(S[c]); g3 = spillOf(S[e])
  return true
}
/** The shader's dEdge: 0 on the window's edge, 1 from `cells` cells inside it. */
function edge(g: HydroGrid, cells: number) {
  if (g.wraps) return 1
  const d = Math.min(cx, g.width - cx, cy, g.height - cy), t = d <= 0 ? 0 : d >= cells ? 1 : d / cells
  return t * t * (3 - 2 * t)
}

/** Ground at a point (degrees, east-positive, any longitude), as the detail shader reads it. Writes `out`. */
export function hydroGround(f: HydroFrame, lon: number, lat: number, out: HydroGround): HydroGround {
  out.h = 0; out.level = 0; out.hasSpill = 0; out.zone = 0
  out.s0 = out.s1 = out.s2 = out.s3 = UNREACHED; out.fx = out.fy = 0
  const o = f.overview, r = f.regional, b = f.basin
  if (o && cell(o.west, o.span, o.north, o.latSpan, o.width, o.height, lon, lat) && hydroAt(o)) {
    out.h = gh; out.s0 = g0; out.s1 = g1; out.s2 = g2; out.s3 = g3; out.fx = gfx; out.fy = gfy; out.hasSpill = 1; out.level = 1
  }
  if (r && cell(r.west, r.span, r.north, r.latSpan, r.width, r.height, lon, lat)) {
    const w = out.level === 1 ? edge(r, 4) : 1
    if (hydroAt(r)) {
      out.h += (gh - out.h) * w
      if (w >= .5) { out.s0 = g0; out.s1 = g1; out.s2 = g2; out.s3 = g3; out.fx = gfx; out.fy = gfy; out.hasSpill = 1 }
      out.level = 2
    }
  }
  if (b && cell(b.west, b.span, b.north, b.latSpan, b.width, b.height, lon, lat)) {
    const x = Math.min(Math.max(Math.floor(cx), 0), b.width - 1), y = Math.min(Math.max(Math.floor(cy), 0), b.height - 1)
    const z = b.zones[y * b.width + x]
    out.zone = z === 1 ? 1 : z === 2 ? 2 : 0
  }
  return out
}

/** The shader's seaShare: bilinear blend of the four cells' "spill <= level". */
export function seaShare(g: HydroGround, level: number) {
  const a = g.s0 <= level ? 1 : 0, b = g.s1 <= level ? 1 : 0, c = g.s2 <= level ? 1 : 0, d = g.s3 <= level ? 1 : 0
  return (a + (b - a) * g.fx) * (1 - g.fy) + (c + (d - c) * g.fx) * g.fy
}

/** Smallest height span over which a waterline is blended, metres: the shader's floor of fwidth(height). */
export const WATERLINE_M = .5
