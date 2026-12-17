// Canvas 2D fallback of the Earth canvas, for browsers without WebGL 2. It is a degraded renderer, not a port: the
// planet is the same one (same EarthView, the camera and maps of navigation.ts, the 1k Blue Marble day image, the
// Black Marble night lights, ETOPO sea level and the illustrative force fields), but it is drawn on the CPU, from a
// low-resolution raster that is scaled up to the canvas, and it leaves out what a CPU cannot afford (see
// CANVAS_EARTH_LIMITS). The page keeps ownership of the canvas size and of the vector overlay (effects.ts).
//
// Pipeline. 1: every raster pixel is inverted through the camera and the map (orthographic, Equal Earth or Mercator)
// to a body-fixed unit direction by Orbcraft's globe inverse, the kernel of navigation.ts's unprojectPoint, a scanline
// at a time with the camera and row terms hoisted out of the loop. 2: that direction is shaded into linear light (imagery, night lights, sea level, terrain,
// wave and heat changes, atmosphere) and encoded to sRGB. 3: the raster is drawn scaled up inside the exact outline of
// the map taken from projectionFor(view) (the d3 projection the vectors use), so the limb and the world edge are
// anti-aliased by the canvas and nothing outside the map is painted; the graticule and the limb halo are vectors.
//
// Budget. The raster covers only the bounds of the map in the viewport (a small globe on a large canvas costs a small
// raster) and is about 100 000 pixels while the camera moves; that count adapts to the measured cost per pixel
// (about 16 ms a frame, never below 30 000 or above 640 000). Once the view has been still for 160 ms the raster is drawn
// once more at up to 640 000 pixels and the page is asked to render again (onChange). A frame whose view, shading
// inputs, forces revisions and imagery are unchanged only draws the cached raster again. Memory: the day and night
// images are kept at 1024 × 512 with a box-filtered pyramid (about 2.8 MB each) and resolved from the pyramid by
// footprint, so a zoomed-out view does not shimmer; the day image is the only fetch at start (one 241 kB file), the night
// image is fetched only when the night side or the night mode is actually shown.
import {transmission} from './eclipse'
import {geoPath} from 'd3-geo'
import type {PlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'
import {gridStep, pixelsPerRadian} from './earth'
import type {Earth, EarthProjection, EarthView} from './earth'
import {createGlobeInverse, globeScale, POLE_LIMIT, projectionFor} from './navigation'

/** What this renderer does not draw; a page can list these next to a "compatibility mode" notice. */
export const CANVAS_EARTH_LIMITS = [
  'clouds', 'imagery-above-1024', 'detail-tiles', 'storm-spirals-and-wind', 'wave-slope-shading', 'etopo-hillshade-outside-relief-mode',
] as const

export interface CanvasEarthRaster {
  /** Pixels of the last raster, its scale to CSS pixels, how many were computed and how long the last one took. */
  width: number
  height: number
  scale: number
  quality: 'live' | 'full'
  /** The part of the viewport the raster covers: the bounds of the map, not the whole canvas. */
  region: Region
  passes: number
  lastMs: number
}

export interface CanvasEarth extends Earth {
  readonly backend: 'canvas2d'
  raster(): CanvasEarthRaster
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
type Field = 'delta' | 'wave' | 'heat' | 'shake'

const ROOT = './assets/surface/'
const SOURCE_W = 1024, SOURCE_H = 512
const LIVE_PIXELS = 100_000, FULL_PIXELS = 640_000
const FRAME_MS = 16, REFINE_MS = 160
const MIN_LIVE_PIXELS = 30_000
const RETRY_MS = 15000, RETRIES = 3

const PI = Math.PI, TAU = PI * 2, D2R = PI / 180, R2D = 180 / PI
const EARTH_M = 6371008.8
const clamp = (v: number, lo: number, hi: number) => v < lo ? lo : v > hi ? hi : v
const ss = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }

// ── the maps: Orbcraft's globe inverse (the one behind navigation.ts's unprojectPoint), filled a scanline at a time ──
const mapScale = globeScale
/** One kernel per page: setView hoists the camera, raster() fills the buffers; nothing is allocated per frame. */
const inverse = createGlobeInverse()

export interface RasterDirections {
  /** x, y, z of the body-fixed unit direction under each raster pixel centre (east-positive longitude, north up). */
  dir: Float32Array
  /** 1 where the pixel lies on the map, 0 off the globe, outside the world or past the Mercator limit. */
  mask: Uint8Array
  covered: number
}

/** A rectangle of the CSS viewport. */
export interface Region { x: number, y: number, width: number, height: number }

/**
 * The body-fixed direction under the centre of every pixel of a `rw` × `rh` raster that covers `region` (default: the
 * whole CSS viewport) of `view`. It is Orbcraft's `createGlobeInverse().raster`, the same inverse as navigation.ts's
 * unprojectPoint (which adds only the viewport bounds), and the inverse of projectionFor(view).
 */
export function rasterDirections(view: Pick<EarthView, 'projection' | 'longitude' | 'latitude' | 'zoom' | 'width' | 'height'>,
                                 rw: number, rh: number, region?: Region, reuse?: Partial<RasterDirections>): RasterDirections {
  const count = rw * rh
  const dir = reuse?.dir && reuse.dir.length >= count * 3 ? reuse.dir : new Float32Array(count * 3)
  const mask = reuse?.mask && reuse.mask.length >= count ? reuse.mask : new Uint8Array(count)
  if (!inverse.setView(view)) { mask.fill(0, 0, count); return {dir, mask, covered: 0} }
  return {dir, mask, covered: inverse.raster(rw, rh, region, dir, mask)}
}

// ── imagery: a box-filtered pyramid and bilinear lookup ──────────────────────────────────────────────────────────────
interface Level { w: number, h: number, data: Uint8ClampedArray }

function pyramid(data: Uint8ClampedArray, w: number, h: number): Level[] {
  const levels: Level[] = [{w, h, data}]
  for (let s = levels[0]; s.w > 64 && s.h > 32; s = levels[levels.length - 1]) {
    const nw = s.w >> 1, nh = s.h >> 1, d = new Uint8ClampedArray(nw * nh * 4)
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const a = ((2 * y) * s.w + 2 * x) * 4, b = a + 4, c = a + s.w * 4, e = c + 4, o = (y * nw + x) * 4
      for (let ch = 0; ch < 3; ch++) d[o + ch] = (s.data[a + ch] + s.data[b + ch] + s.data[c + ch] + s.data[e + ch] + 2) >> 2
      d[o + 3] = 255
    }
    levels.push({w: nw, h: nh, data: d})
  }
  return levels
}

let sr = 0, sg = 0, sb = 0
/** Bilinear lookup at (u, v) in [0, 1]²: wrapped in longitude, clamped at the poles. Writes sr, sg, sb (0 … 255). */
function texel(l: Level, u: number, v: number) {
  const w = l.w, h = l.h, d = l.data
  const x = u * w - .5, y = v * h - .5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0
  let xa = x0 % w
  if (xa < 0) xa += w
  const xb = xa + 1 === w ? 0 : xa + 1
  const ya = y0 < 0 ? 0 : y0 >= h ? h - 1 : y0, yb = y0 + 1 < 0 ? 0 : y0 + 1 >= h ? h - 1 : y0 + 1
  const a = (ya * w + xa) * 4, b = (ya * w + xb) * 4, c = (yb * w + xa) * 4, e = (yb * w + xb) * 4
  const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy
  sr = d[a] * w00 + d[b] * w10 + d[c] * w01 + d[e] * w11
  sg = d[a + 1] * w00 + d[b + 1] * w10 + d[c + 1] * w01 + d[e + 1] * w11
  sb = d[a + 2] * w00 + d[b + 2] * w10 + d[c + 2] * w01 + d[e + 2] * w11
}

/** Bilinear lookup in a float grid (the force fields), wrapped in longitude and clamped at the poles. */
function grid(a: Float32Array, w: number, h: number, u: number, v: number): number {
  const x = u * w - .5, y = v * h - .5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0
  let xa = x0 % w
  if (xa < 0) xa += w
  const xb = xa + 1 === w ? 0 : xa + 1
  const ya = y0 < 0 ? 0 : y0 >= h ? h - 1 : y0, yb = y0 + 1 < 0 ? 0 : y0 + 1 >= h ? h - 1 : y0 + 1
  return (a[ya * w + xa] * (1 - fx) + a[ya * w + xb] * fx) * (1 - fy) + (a[yb * w + xa] * (1 - fx) + a[yb * w + xb] * fx) * fy
}

/** ETOPO metres at (u, v) from the 1024 × 512 overview; the void marker counts as sea level, as in the GPU path. */
function elevation(a: Int16Array, u: number, v: number): number {
  const x = u * SOURCE_W - .5, y = v * SOURCE_H - .5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0
  let xa = x0 % SOURCE_W
  if (xa < 0) xa += SOURCE_W
  const xb = xa + 1 === SOURCE_W ? 0 : xa + 1
  const ya = y0 < 0 ? 0 : y0 >= SOURCE_H ? SOURCE_H - 1 : y0, yb = y0 + 1 < 0 ? 0 : y0 + 1 >= SOURCE_H ? SOURCE_H - 1 : y0 + 1
  const p = a[ya * SOURCE_W + xa], q = a[ya * SOURCE_W + xb], r = a[yb * SOURCE_W + xa], s = a[yb * SOURCE_W + xb]
  return ((p === -32768 ? 0 : p) * (1 - fx) + (q === -32768 ? 0 : q) * fx) * (1 - fy)
    + ((r === -32768 ? 0 : r) * (1 - fx) + (s === -32768 ? 0 : s) * fx) * fy
}

// ── colour ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The shader's close fit of the sRGB decode, on a 0 … 1 channel. */
const lin1 = (c: number) => c * c * (c * .305306 + .682171) + c * .012522
const ENCODE = (() => {
  const t = new Uint8Array(4096)
  for (let i = 0; i < t.length; i++) {
    const c = i / 4095
    t[i] = Math.round(255 * (c <= .0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - .055))
  }
  return t
})()
const encode = (c: number) => ENCODE[c <= 0 ? 0 : c >= 1 ? 4095 : (c * 4095 + .5) | 0]
/** Soft shoulder above .82, so the lit side compresses instead of clipping. */
const soft = (c: number) => c <= .82 ? c : .82 + .18 * (1 - Math.exp(-(c - .82) / .18))
const lum = (r: number, g: number, b: number) => r * .2126 + g * .7152 + b * .0722

let tr = 0, tg = 0, tb = 0
const put = (r: number, g: number, b: number) => { tr = r; tg = g; tb = b }
const blend = (r: number, g: number, b: number, t: number) => { tr += (r - tr) * t; tg += (g - tg) * t; tb += (b - tb) * t }
/** Hypsometric tint of the relief mode, linear light, for metres above the chosen sea level. */
function hypsometric(h: number) {
  if (h < 0) {
    const d = -h
    put(.50, .76, .86); blend(.27, .55, .78, ss(0, 200, d)); blend(.10, .27, .55, ss(200, 3500, d)); blend(.04, .10, .30, ss(3500, 8000, d))
  } else {
    put(.30, .50, .30); blend(.58, .64, .40, ss(0, 400, h)); blend(.80, .70, .50, ss(400, 1400, h))
    blend(.62, .47, .37, ss(1400, 3000, h)); blend(.95, .94, .93, ss(3200, 5200, h))
  }
  tr = lin1(tr); tg = lin1(tg); tb = lin1(tb)
}
/** Display palette of the thermal mode (illustrative degrees Celsius), linear light. */
function thermal(t: number) {
  const x = clamp((t + 40) / 90, 0, 1)
  put(.10, .08, .30); blend(.16, .30, .68, ss(0, .25, x)); blend(.42, .70, .86, ss(.22, .45, x)); blend(.93, .90, .78, ss(.45, .6, x))
  blend(.96, .62, .30, ss(.6, .75, x)); blend(.80, .20, .14, ss(.75, .92, x)); blend(1, .95, .75, ss(.95, 1, x))
  tr = lin1(tr); tg = lin1(tg); tb = lin1(tb)
}

// ── the shading pass ─────────────────────────────────────────────────────────────────────────────────────────────────
interface Fields { w: number, h: number, delta?: Float32Array, wave?: Float32Array, heat?: Float32Array, shake?: Float32Array }

interface ShadeParams {
  eclipse?: EarthView['eclipse']
  mode: 0 | 1 | 2 | 3
  lighting: boolean
  atmosphere: boolean
  ortho: boolean
  sun: readonly [number, number, number]
  camera: readonly [number, number, number]
  camLon: number
  sea: number
  time: number
  day?: Level[]
  night?: Level[]
  overview?: Int16Array
  dayLevel: number
  nightLevel: number
  fields?: Fields
}

interface ShadeStats { lonMin: number, lonMax: number, latMin: number, latMax: number, sawDark: boolean }

const MODE_IDS = {natural: 0, night: 1, relief: 2, thermal: 3} as const
const EARTH_TEXEL_X = 1 / SOURCE_W, EARTH_TEXEL_Y = 1 / SOURCE_H

function shade(p: ShadeParams, rw: number, rh: number, dir: Float32Array, mask: Uint8Array, out: Uint8ClampedArray): ShadeStats {
  const count = rw * rh
  const {mode, lighting, atmosphere, ortho, sea, time, overview, fields} = p
  const [sunX, sunY, sunZ] = p.sun, [vx, vy, vz] = p.camera
  const day = p.day?.[Math.min(p.dayLevel, p.day.length - 1)], night = p.night?.[Math.min(p.nightLevel, p.night.length - 1)]
  const lit0 = lighting && mode !== 1
  const hasElev = overview !== undefined
  const delta = fields?.delta, waveF = fields?.wave, heatF = fields?.heat, shakeF = fields?.shake
  const fw = fields?.w ?? 1, fh = fields?.h ?? 1
  // The sun's glint on the sea: the half vector is constant on a globe (one view direction), per pixel on a flat map.
  let hx = sunX + vx, hy = sunY + vy, hz = sunZ + vz
  const hn = Math.hypot(hx, hy, hz) || 1
  hx /= hn; hy /= hn; hz /= hn
  const vh = clamp(vx * hx + vy * hy + vz * hz, 0, 1)
  const globeFres = .02 + .98 * (1 - vh) ** 5
  let lonMin = Infinity, lonMax = -Infinity, latMin = Infinity, latMax = -Infinity, sawDark = false
  const camLon = p.camLon
  const need = (mode === 2 || delta !== undefined)

  for (let i = 0; i < count; i++) {
    const o = i * 4
    if (mask[i] === 0) { out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 0; continue }
    const x = dir[i * 3], y = dir[i * 3 + 1], z = dir[i * 3 + 2]
    const rho = Math.sqrt(x * x + y * y)
    const lonR = Math.atan2(y, x), latR = Math.atan2(z, rho)
    const u = lonR / TAU + .5, v = .5 - latR / PI
    let dl = lonR - camLon
    if (dl > PI) dl -= TAU
    else if (dl < -PI) dl += TAU
    if (dl < lonMin) lonMin = dl
    if (dl > lonMax) lonMax = dl
    if (latR < latMin) latMin = latR
    if (latR > latMax) latMax = latR
    const cl = rho < .02 ? .02 : rho

    const mu = x * sunX + y * sunY + z * sunZ
    const sunUp = lit0 ? mu : 1
    const dayF = ss(-.1, .18, sunUp)
    const twilight = lit0 ? Math.exp(-(((mu + .01) / .06) ** 2)) : 0
    const sunT = ss(-.02, .30, sunUp)
    const sunG = .62 + .36 * sunT, sunB = .40 + .55 * sunT
    if (lit0 && mu < -.08) sawDark = true

    // Imagery: the day image, or a plain physical palette from ETOPO (and a deep ocean without it) while it is missing.
    let dr: number, dg: number, db: number
    if (day) { texel(day, u, v); dr = sr / 255; dg = sg / 255; db = sb / 255 }
    else if (hasElev) {
      const h = elevation(overview, u, v), alat = Math.abs(latR * R2D)
      const dry = ss(12, 22, alat) * (1 - ss(34, 44, alat))
      let lr = .24 + (.62 - .24) * dry, lg = .33 + (.53 - .33) * dry, lb = .16 + (.38 - .16) * dry
      const cold = ss(40, 50, alat); lr += (.30 - lr) * cold; lg += (.36 - lg) * cold; lb += (.22 - lb) * cold
      const high = ss(1500, 3500, h); lr += (.52 - lr) * high; lg += (.46 - lg) * high; lb += (.40 - lb) * high
      const ice = Math.max(ss(62, 72, alat), ss(4500, 5500, h)); lr += (.90 - lr) * ice; lg += (.92 - lg) * ice; lb += (.94 - lb) * ice
      const deep = ss(0, 2500, -h), sr0 = .10 - .07 * deep, sg0 = .32 - .23 * deep, sb0 = .42 - .18 * deep
      const land = ss(-1, 1, h)
      dr = sr0 + (lr - sr0) * land; dg = sg0 + (lg - sg0) * land; db = sb0 + (lb - sb0) * land
    } else { dr = 9 / 255; dg = 28 / 255; db = 62 / 255 }
    let ar = lin1(dr), ag = lin1(dg), ab = lin1(db)
    const dayLum = lum(ar, ag, ab)

    // Water from colour (fine), refined by ETOPO (coarse): Blue Marble seas are blue-dominant and dark.
    const colourWater = ss(.015, .06, db - Math.max(dr * 1.05, dg * .92)) * ss(.55, .25, dg)
    const e0 = hasElev ? elevation(overview, u, v) : 400 + (-3800 - 400) * colourWater
    const dh = delta ? grid(delta, fw, fh, u, v) : 0
    const land0 = hasElev ? (1 - colourWater) + ((e0 >= 0 ? 1 : 0) - (1 - colourWater)) * ss(120, 450, Math.abs(e0)) : 1 - colourWater
    const total = e0 + dh
    const wetNow = ss(sea + 2, sea - 25, total), wetThen = ss(2, -25, e0)
    const flood = land0 * Math.max(wetNow - wetThen, 0), exposed = (1 - land0) * Math.max(wetThen - wetNow, 0)
    const water = clamp(1 - land0 + flood - exposed, 0, 1)

    // Surface colour changes: terrain raised or lowered by the forces, seabed laid bare, ground drowned.
    if (dh !== 0 || flood > 0 || exposed > 0) {
      const dry = 1 - water
      const rise = ss(150, 2600, dh) * dry * .6
      ar += (lin1(.40) - ar) * rise; ag += (lin1(.34) - ag) * rise; ab += (lin1(.29) - ab) * rise
      const snow = ss(3800, 5400, total) * ss(80, 900, dh) * dry
      ar += (.8 - ar) * snow; ag += (.8 - ag) * snow; ab += (.8 - ab) * snow
      const sink = ss(60, 1600, -dh) * dry * .75
      ar += (lin1(.10) - ar) * sink; ag += (lin1(.08) - ag) * sink; ab += (lin1(.075) - ab) * sink
      ar += (lin1(.55) - ar) * exposed; ag += (lin1(.49) - ag) * exposed; ab += (lin1(.40) - ab) * exposed
      if (flood > 0) {
        const depth = Math.max(sea - total, 0), clear = ss(0, 150, depth), k = flood * (.6 + .4 * ss(0, 40, depth))
        ar += (lin1(.16) + (lin1(.04) - lin1(.16)) * clear - ar) * k
        ag += (lin1(.30) + (lin1(.12) - lin1(.30)) * clear - ag) * k
        ab += (lin1(.30) + (lin1(.26) - lin1(.30)) * clear - ab) * k
      }
    }
    // The illustrative wave field: crests lighten and foam whitens the open sea.
    if (waveF && water > 0) {
      const wave = grid(waveF, fw, fh, u, v), crest = wave / (Math.abs(wave) + 3)
      const pos = Math.max(crest, 0) * .25 * water
      ar += (ar * (1 + .55 * crest) - ar) * water + lin1(.10) * pos
      ag += (ag * (1 + .55 * crest) - ag) * water + lin1(.30) * pos
      ab += (ab * (1 + .55 * crest) - ab) * water + lin1(.36) * pos
      const hash = Math.sin(u * 91237 + v * 17321) * 43758.5453
      const foam = ss(2.5, 9, wave) * water * .45 * (.6 + .4 * (hash - Math.floor(hash)))
      ar += (lin1(.70) - ar) * foam; ag += (lin1(.80) - ag) * foam; ab += (lin1(.84) - ab) * foam
    }

    // Relief slope (east, north, up basis): the height change of the forces, and ETOPO in the relief mode.
    let slopeX = 0, slopeY = 0
    if (need) {
      const kE = mode === 2 ? 14 : 0, kD = delta ? 110 : 0
      const dxm = 2 * EARTH_TEXEL_X * TAU * EARTH_M * cl, dym = 2 * EARTH_TEXEL_Y * PI * EARTH_M
      let hE = 0, hW = 0, hN = 0, hS = 0
      if (kE && hasElev) {
        hE = elevation(overview, u + EARTH_TEXEL_X, v) * kE; hW = elevation(overview, u - EARTH_TEXEL_X, v) * kE
        hS = elevation(overview, u, v + EARTH_TEXEL_Y) * kE; hN = elevation(overview, u, v - EARTH_TEXEL_Y) * kE
      }
      if (kD && delta) {
        hE += grid(delta, fw, fh, u + EARTH_TEXEL_X, v) * kD; hW += grid(delta, fw, fh, u - EARTH_TEXEL_X, v) * kD
        hS += grid(delta, fw, fh, u, v + EARTH_TEXEL_Y) * kD; hN += grid(delta, fw, fh, u, v - EARTH_TEXEL_Y) * kD
      }
      slopeX = (hE - hW) / dxm; slopeY = (hN - hS) / dym
    }
    const slopeLen = Math.sqrt(1 + slopeX * slopeX + slopeY * slopeY)

    // The sun in the local (east, north, up) basis.
    let cr: number, cg: number, cb: number
    const rhoSafe = rho < 1e-6 ? 1e-6 : rho
    const ex = -y / rhoSafe, ey = x / rhoSafe
    if (mode === 2) {
      // Relief: ETOPO hypsometry with a fixed north-west hillshade.
      if (hasElev || fields) hypsometric(total - sea); else { tr = ar; tg = ag; tb = ab }
      const shadeK = clamp((.45 * slopeX - .45 * slopeY + .77) / slopeLen / .999 * 1.25, 0, 1.3)
      const k = (.3 + .75 * shadeK) * (lit0 ? .22 + .78 * dayF : 1)
      cr = tr * k; cg = tg * k; cb = tb * k
    } else if (mode === 3) {
      let t = -26 + 54 * cl ** 1.4 - 6.5 * Math.max(total - sea, 0) / 1000 + (lit0 ? 7 * mu : 0) * (1 - .7 * water)
      const heat = heatF ? grid(heatF, fw, fh, u, v) : 0
      t += heat * 95
      thermal(t)
      const k = .62 + .5 * Math.sqrt(dayLum), hot = ss(.6, 1, heat) * .6
      cr = tr * k + lin1(1) * hot; cg = tg * k + lin1(.92) * hot; cb = tb * k + lin1(.7) * hot
    } else if (mode === 1) {
      cr = ar * .010; cg = ag * .013; cb = ab * .026
    } else {
      // Natural light: the Blue Marble already carries its own hillshade, so only changed terrain is shaded here.
      let shading = 1
      if (delta) {
        // Light from the sun (or from the viewer when unlit), pushed to the north-west for legibility.
        let le = 0, ln = 0, lu = 1
        if (lit0) {
          const nx = -z * x / rhoSafe, ny = -z * y / rhoSafe, nz = rho
          le = sunX * ex + sunY * ey; ln = sunX * nx + sunY * ny + sunZ * nz; lu = mu
        }
        let re = le - .389, rn = ln + .389
        const rl = Math.hypot(re, rn, lu) || 1
        re /= rl; rn /= rl; const ru = lu / rl
        shading = clamp(((-slopeX * re - slopeY * rn + ru) / slopeLen + .2) / (ru + .2), .3, 2.2)
      }
      const lit = lit0 ? Math.max(mu, 0) * (1 + (shading - 1) * ss(-.05, .15, mu)) : shading * .92 + .08
      const tw = twilight * .5
      cr = ar * lit * 1.08 * (1 + .18 * tw)
      cg = ag * sunG * lit * 1.08 * (1 - .12 * tw)
      cb = ab * sunB * lit * 1.08 * (1 - .28 * tw)
      if (lit0 && water > .02 && mu > 0) {
        let nh: number, fres: number
        if (ortho) { nh = x * hx + y * hy + z * hz; fres = globeFres } else { nh = Math.sqrt((1 + mu) / 2); fres = .02 + .98 * (1 - nh) ** 5 }
        if (nh > .9) {
          const spec = ((nh ** 300) * 1.1 + (ortho ? (nh ** 40) * .018 : 0)) * ss(0, .1, mu) * (ortho ? 1 : .5)
          const g = water * spec * (.35 + fres)
          cr += g; cg += g * sunG; cb += g * sunB
        }
      }
    }

    // City lights: on the night side of the natural view, everywhere in the night mode.
    if (night && (mode === 0 || mode === 1)) {
      const dark = mode === 1 ? 1 : lit0 ? 1 - ss(-.14, .03, mu) : 0
      if (dark > .001) {
        texel(night, u, v)
        const nr = sr / 255, ng = sg / 255, nb = sb / 255
        const city = ss(.22, .62, (nr + ng + nb) / 3) * ss(-.06, .10, nr - nb)
        const lr = lin1(nr), lg = lin1(ng), lb = lin1(nb)
        const bright = city * (mode === 1 ? 2.4 : 1.9), dim = (1 - city) * (mode === 1 ? .10 : .035), k = dark * (1 - flood)
        cr += (lr * bright * 1.30 + lr * dim * .55) * k
        cg += (lg * bright * 1.02 + lg * dim * .65) * k
        cb += (lb * bright * .72 + lb * dim) * k
      }
    }

    if (p.eclipse && lit0 && mu>0 && (mode===0||mode===2)) {
      const visible = .012 + .988*transmission(p.eclipse,x,y,z)
      cr*=visible;cg*=visible;cb*=visible
    }
    // Molten rock and impact melt (a simplified glow, no crack texture), then seismic shimmer.
    if (heatF && mode !== 3) {
      const heat = grid(heatF, fw, fh, u, v)
      if (heat > .01) {
        const k = mode === 2 ? .6 : 1
        const crust = ss(.04, .35, heat) * (1 - water) * .85, dk = lit0 ? .2 + .8 * dayF : .3
        cr += (lin1(.07) * dk - cr) * crust; cg += (lin1(.05) * dk - cg) * crust; cb += (lin1(.045) * dk - cb) * crust
        const steam = ss(.05, .6, heat) * water * (1 - land0) * .55, sk = .06 + .94 * dayF
        cr += (.55 * sk - cr) * steam; cg += (.56 * sk - cg) * steam; cb += (.58 * sk - cb) * steam
        const e = ss(.05, .8, heat) * .61 + ss(.75, 1, heat) * .8, hot = ss(.3, .9, e), white = ss(1, 1.5, e), wk = (1 - .75 * water) * e * 1.6 * k
        cr += (.50 + .50 * hot + (1 - .50 - .50 * hot) * white) * wk
        cg += (.03 + .33 * hot + (.82 - .03 - .33 * hot) * white) * wk
        cb += (.0 + .03 * hot + (.42 - .03 * hot) * white) * wk
        cr += heat * heat * .22 * k; cg += heat * heat * .066 * k; cb += heat * heat * .011 * k
      }
    }
    if (shakeF) {
      const shake = grid(shakeF, fw, fh, u, v)
      if (shake > .005) {
        const ring = ss(.02, .35, shake) * (.6 + .4 * Math.sin(time * 24 + shake * 40)), k = ring * .025 * (1 - water * .6)
        cr = cr * (1 + .22 * ring) + k; cg = cg * (1 + .22 * ring) + lin1(.72) * k; cb = cb * (1 + .22 * ring) + lin1(.38) * k
      }
    }

    // Atmosphere: haze towards the limb of a globe, a faint veil on a flat map.
    if (atmosphere) {
      const atmLit = mode === 1 ? .18 : lit0 ? ss(-.22, .30, mu) : 1
      const sky = .03 + atmLit, skyR = .18 * sky + twilight * .35, skyG = .40 * sky + twilight * .14, skyB = sky + twilight * .049
      if (ortho) {
        const t = 1 - clamp(x * vx + y * vy + z * vz, 0, 1), t2 = t * t, t8 = t2 * t2 * t2 * t2
        const rim = clamp(t2 * t * .72 + .05 * atmLit, 0, .85)
        cr += (skyR * .9 - cr) * rim + skyR * t8 * .22
        cg += (skyG * .9 - cg) * rim + skyG * t8 * .22
        cb += (skyB * .9 - cb) * rim + skyB * t8 * .22
      } else {
        const veil = .05 * atmLit
        cr += (skyR * .6 - cr) * veil; cg += (skyG * .6 - cg) * veil; cb += (skyB * .6 - cb) * veil
      }
    }

    out[o] = encode(soft(cr)); out[o + 1] = encode(soft(cg)); out[o + 2] = encode(soft(cb)); out[o + 3] = 255
  }
  return {lonMin, lonMax, latMin, latMax, sawDark}
}

/** Gives the pixels just off the map the colour of their on-map neighbour, so a scaled-up edge never blends with black. */
function dilate(rw: number, rh: number, mask: Uint8Array, out: Uint8ClampedArray) {
  for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) {
    const q = j * rw + i
    if (mask[q] !== 0) continue
    const s = i > 0 && mask[q - 1] ? q - 1 : i < rw - 1 && mask[q + 1] ? q + 1 : j > 0 && mask[q - rw] ? q - rw : j < rh - 1 && mask[q + rw] ? q + rw : -1
    if (s < 0) continue
    out[q * 4] = out[s * 4]; out[q * 4 + 1] = out[s * 4 + 1]; out[q * 4 + 2] = out[s * 4 + 2]; out[q * 4 + 3] = 255
  }
}

// ── the renderer ─────────────────────────────────────────────────────────────────────────────────────────────────────
interface Surface { canvas: HTMLCanvasElement | OffscreenCanvas, ctx: Ctx2D }

function surface(width: number, height: number, readback: boolean): Surface | undefined {
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height)
    : typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), {width, height}) : undefined
  const ctx = canvas?.getContext('2d', readback ? {willReadFrequently: true} : undefined) as Ctx2D | null | undefined
  return canvas && ctx ? {canvas, ctx} : undefined
}

interface Key {
  eclipse?: EarthView['eclipse']
  projection: string, width: number, height: number, longitude: number, latitude: number, zoom: number
  cw: number, ch: number, mode: number, lighting: boolean, atmosphere: boolean, sunLon: number, sunLat: number, sea: number
  forces?: PlanetForces, terrain: number, wave: number, heat: number, shake: number, overview?: Int16Array
  epoch: number
}

function sameKey(a: Key, b: Key): boolean {
  return a.projection === b.projection && a.width === b.width && a.height === b.height && a.longitude === b.longitude
    && a.latitude === b.latitude && a.zoom === b.zoom && a.cw === b.cw && a.ch === b.ch && a.mode === b.mode
    && a.eclipse === b.eclipse && a.lighting === b.lighting && a.atmosphere === b.atmosphere && a.sunLon === b.sunLon && a.sunLat === b.sunLat
    && a.sea === b.sea && a.forces === b.forces && a.terrain === b.terrain && a.wave === b.wave && a.heat === b.heat
    && a.shake === b.shake && a.overview === b.overview && a.epoch === b.epoch
}

function nonZero(a: ArrayLike<number> | undefined, eps: number, length: number): boolean {
  if (!a || a.length !== length) return false
  for (let i = 0; i < length; i++) if (a[i] > eps || a[i] < -eps) return true
  return false
}

/**
 * The Canvas 2D fallback. Returns undefined when the canvas offers no 2D context (including a canvas that already
 * holds a WebGL context: those cannot be switched, so a page whose WebGL 2 setup failed after creating the context
 * has to replace the canvas element first). The canvas keeps the page's size; the raster follows `canvas.width` and
 * `canvas.height` as the device pixels and `view.width` / `view.height` as the CSS viewport, like createEarth.
 */
export function createCanvasEarth(canvas: HTMLCanvasElement, onChange: () => void): CanvasEarth | undefined {
  const context = canvas.getContext('2d', {alpha: true}) as CanvasRenderingContext2D | null
  if (!context) return undefined
  const ctx: CanvasRenderingContext2D = context

  let disposed = false
  const abort = new AbortController()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const pending = new Set<string>()
  const attempts = new Map<string, number>()
  const blockedUntil = new Map<string, number>()
  const images: {day?: Level[], night?: Level[]} = {}
  let epoch = 0
  const notify = () => { if (!disposed) onChange() }

  async function load(layer: 'day' | 'night', file: string) {
    if (disposed || pending.has(file) || images[layer] || (blockedUntil.get(file) ?? 0) > Date.now()) return
    pending.add(file)
    let bitmap: ImageBitmap | undefined
    try {
      const response = await fetch(ROOT + file, {signal: abort.signal})
      if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`)
      const blob = await response.blob()
      bitmap = await createImageBitmap(blob, {premultiplyAlpha: 'none', colorSpaceConversion: 'none', resizeWidth: SOURCE_W, resizeHeight: SOURCE_H, resizeQuality: 'high'})
      const scratch = surface(SOURCE_W, SOURCE_H, true)
      if (!scratch) throw new Error('no 2D surface to decode the image')
      try { (scratch.ctx as CanvasRenderingContext2D).imageSmoothingQuality = 'high' } catch { /* optional */ }
      scratch.ctx.drawImage(bitmap, 0, 0, SOURCE_W, SOURCE_H)
      const pixels = scratch.ctx.getImageData(0, 0, SOURCE_W, SOURCE_H).data
      if (disposed || abort.signal.aborted) return
      images[layer] = pyramid(new Uint8ClampedArray(pixels), SOURCE_W, SOURCE_H)
      epoch++
      attempts.delete(file)
      blockedUntil.delete(file)
      notify()
    } catch {
      if (disposed || abort.signal.aborted) return
      const n = (attempts.get(file) ?? 0) + 1
      attempts.set(file, n)
      blockedUntil.set(file, n < RETRIES ? Date.now() + RETRY_MS * n - 1 : Infinity)
      if (n < RETRIES) {
        const timer = setTimeout(() => { timers.delete(timer); void load(layer, file) }, RETRY_MS * n)
        timers.add(timer)
      }
    } finally {
      bitmap?.close?.()
      pending.delete(file)
    }
  }
  void load('day', 'day-1024.jpg')

  // The raster and its cache.
  let target: Surface | undefined
  let image: ImageData | undefined
  let buffers: Partial<RasterDirections> = {}
  let cached: {key: Key, rw: number, rh: number, stats: ShadeStats, scale: number, quality: 'live' | 'full'} | undefined
  let projection: {key: string, value: ReturnType<typeof projectionFor>, region: Region} | undefined
  const info: CanvasEarthRaster = {width: 0, height: 0, scale: 0, quality: 'live', region: {x: 0, y: 0, width: 0, height: 0}, passes: 0, lastMs: 0}
  let msPerPixel = 0, livePixels = LIVE_PIXELS
  let refineWanted = false, refineTimer: ReturnType<typeof setTimeout> | undefined
  const fieldState = {source: undefined as PlanetForces | undefined, rev: {} as Record<string, number>, active: {} as Record<Field, boolean>}

  function fieldsFor(forces: PlanetForces | undefined): Fields | undefined {
    if (!forces || !(forces.width > 1 && forces.height > 1)) return undefined
    const {width, height, revision} = forces, length = width * height
    if (fieldState.source !== forces) { fieldState.source = forces; fieldState.rev = {} }
    const check = (name: Field, rev: number, data: Float32Array, eps: number) => {
      if (fieldState.rev[name] !== rev) { fieldState.rev[name] = rev; fieldState.active[name] = nonZero(data, eps, length) }
    }
    check('delta', revision.terrain, forces.heightDelta, .5)
    check('wave', revision.wave, forces.wave, .02)
    check('heat', revision.heat, forces.heat, .005)
    check('shake', revision.shake, forces.shake, .005)
    const a = fieldState.active
    if (!a.delta && !a.wave && !a.heat && !a.shake) return undefined
    return {
      w: width, h: height, delta: a.delta ? forces.heightDelta : undefined, wave: a.wave ? forces.wave : undefined,
      heat: a.heat ? forces.heat : undefined, shake: a.shake ? forces.shake : undefined,
    }
  }

  /** The d3 projection of the view and the part of the viewport its outline touches (a globe far from filling the view
   * gets a raster of its own size, not of the whole canvas). */
  function projectionOf(view: EarthView) {
    const id = [view.projection, view.width, view.height, view.longitude, view.latitude, view.zoom].join('|')
    if (projection?.key !== id) {
      const value = projectionFor(view)
      const [[bx0, by0], [bx1, by1]] = geoPath(value).bounds({type: 'Sphere'})
      const x0 = Math.max(0, Math.floor(bx0 - 2)), y0 = Math.max(0, Math.floor(by0 - 2))
      const x1 = Math.min(view.width, Math.ceil(bx1 + 2)), y1 = Math.min(view.height, Math.ceil(by1 + 2))
      const ok = Number.isFinite(x0 + y0 + x1 + y1) && x1 - x0 >= 4 && y1 - y0 >= 4
      projection = {key: id, value, region: ok ? {x: x0, y: y0, width: x1 - x0, height: y1 - y0} : {x: 0, y: 0, width: view.width, height: view.height}}
    }
    return projection
  }

  function render(view: EarthView, forces: PlanetForces, overview?: Int16Array) {
    if (disposed) return
    const cw = canvas.width, ch = canvas.height
    if (!(cw > 0 && ch > 0 && view.width > 0 && view.height > 0)) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, cw, ch)
    if (!(Number.isFinite(view.longitude) && Number.isFinite(view.latitude) && Number.isFinite(view.zoom))) return

    const cssW = view.width, cssH = view.height
    const ppr = pixelsPerRadian(view)
    const geometry = projectionOf(view), region = geometry.region
    const sun = view.sun && Number.isFinite(view.sun[0]) && Number.isFinite(view.sun[1]) ? view.sun : [0, 0] as const
    const ovr = overview && overview.length === SOURCE_W * SOURCE_H ? overview : undefined
    const fields = fieldsFor(forces)
    const mode = MODE_IDS[view.mode] ?? 0
    const key: Key = {
      projection: view.projection, width: cssW, height: cssH, longitude: view.longitude, latitude: view.latitude, zoom: view.zoom,
      cw, ch, mode, eclipse:view.eclipse, lighting: !!view.lighting, atmosphere: !!view.atmosphere, sunLon: sun[0], sunLat: sun[1],
      sea: Number.isFinite(view.seaLevel) ? view.seaLevel : 0, forces: fields ? forces : undefined,
      terrain: fields ? forces.revision.terrain : 0, wave: fields ? forces.revision.wave : 0, heat: fields ? forces.revision.heat : 0,
      shake: fields ? forces.revision.shake : 0, overview: ovr, epoch,
    }

    // Raster size: the live budget adapts to the measured cost; the refined one is capped by FULL_PIXELS.
    const area = region.width * region.height
    const fullScale = Math.min(1, cw / cssW, ch / cssH, Math.sqrt(FULL_PIXELS / area))
    const liveScale = Math.min(1, Math.sqrt(livePixels / area))
    // A frame whose inputs are unchanged reuses the raster; it is redrawn finer only once the view has settled.
    const hit = cached !== undefined && sameKey(cached.key, key)
    const refine = hit && refineWanted && cached!.quality === 'live'
    const scale = refine ? fullScale : hit ? cached!.scale : Math.min(fullScale, liveScale)
    const quality: 'live' | 'full' = scale >= fullScale * .999 ? 'full' : 'live'
    const rw = hit && !refine ? cached!.rw : Math.max(8, Math.round(region.width * scale))
    const rh = hit && !refine ? cached!.rh : Math.max(8, Math.round(region.height * scale))

    if (!hit || refine) {
      refineWanted = false
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const directions = rasterDirections(view, rw, rh, region, buffers)
      buffers = directions
      if (!target || target.canvas.width !== rw || target.canvas.height !== rh) {
        target = surface(rw, rh, false)
        image = target ? target.ctx.createImageData(rw, rh) : undefined
      }
      if (!target || !image) return
      const camLat = clamp(view.latitude, -POLE_LIMIT, POLE_LIMIT) * D2R, camLon = view.longitude * D2R
      const sl = Math.sin(sun[0] * D2R), cl = Math.cos(sun[0] * D2R), sp = Math.sin(sun[1] * D2R), cp = Math.cos(sun[1] * D2R)
      // One texel of the 1k image per raster pixel; a coarser pyramid level when the raster is coarser than that.
      const lod = Math.log2(SOURCE_W / TAU / (ppr * scale))
      const level = Math.max(0, Math.round(lod + .3))
      const stats = shade({
        mode, lighting: key.lighting, atmosphere: key.atmosphere, ortho: view.projection === 'orthographic',
        eclipse:view.eclipse, sun: [cp * cl, cp * sl, sp], camera: [Math.cos(camLat) * Math.cos(camLon), Math.cos(camLat) * Math.sin(camLon), Math.sin(camLat)],
        camLon, sea: key.sea, time: (view.time || 0) % 3600, day: images.day, night: images.night, overview: ovr,
        dayLevel: level, nightLevel: level, fields,
      }, rw, rh, directions.dir, directions.mask, image.data)
      dilate(rw, rh, directions.mask, image.data)
      target.ctx.putImageData(image, 0, 0)
      const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0
      cached = {key, rw, rh, stats, scale, quality}
      info.width = rw; info.height = rh; info.region = region; info.scale = scale; info.quality = quality; info.passes++; info.lastMs = ms
      if (rw * rh >= 20000) {
        const per = ms / (rw * rh)
        msPerPixel = msPerPixel ? msPerPixel * .6 + per * .4 : per
        const wanted = clamp(FRAME_MS / msPerPixel, MIN_LIVE_PIXELS, FULL_PIXELS)
        if (wanted > livePixels * 1.3 || wanted < livePixels * .75) livePixels = wanted
      }
      // The night image only when the night side (or the night mode) is on screen.
      if (stats.sawDark || mode === 1) void load('night', 'night.jpg')
      if (refineTimer) clearTimeout(refineTimer)
      refineTimer = undefined
      if (quality === 'live') {
        refineTimer = setTimeout(() => { refineTimer = undefined; if (!disposed) { refineWanted = true; onChange() } }, REFINE_MS)
      }
    }
    if (!cached || !target) return

    // Composite in CSS pixels: halo, the raster inside the exact outline of the map, then the graticule.
    const path = geoPath(geometry.value, ctx)
    ctx.setTransform(cw / cssW, 0, 0, ch / cssH, 0, 0)
    if (view.projection === 'orthographic' && key.atmosphere) drawHalo(ctx, view, key, sun)
    ctx.save()
    ctx.beginPath()
    path({type: 'Sphere'})
    ctx.clip()
    ctx.imageSmoothingEnabled = true
    try { ctx.imageSmoothingQuality = 'medium' } catch { /* optional */ }
    ctx.drawImage(target.canvas as CanvasImageSource, 0, 0, cached.rw, cached.rh, region.x, region.y, region.width, region.height)
    ctx.restore()
    if (view.grid) drawGrid(ctx, path, view, cached.stats, gridStep(ppr))
    ctx.setTransform(1, 0, 0, 1, 0, 0)
  }

  return {
    backend: 'canvas2d',
    render,
    raster: () => ({...info}),
    dispose() {
      if (disposed) return
      disposed = true
      abort.abort()
      timers.forEach(clearTimeout)
      timers.clear()
      if (refineTimer) clearTimeout(refineTimer)
      refineTimer = undefined
      target = undefined; image = undefined; buffers = {}; cached = undefined; projection = undefined
      images.day = undefined; images.night = undefined
    },
    stats() {
      if (disposed) return {resolution: 0, loaded: 0, pending: 0}
      return {resolution: images.day ? SOURCE_W : 0, loaded: (images.day ? 1 : 0) + (images.night ? 1 : 0), pending: pending.size}
    },
  }
}

// ── vector parts: the halo of a globe and the graticule ─────────────────────────────────────────────────────────────
function drawHalo(ctx: CanvasRenderingContext2D, view: EarthView, key: Key, sun: readonly number[]) {
  const R = mapScale('orthographic', view.zoom), cx = view.width / 2, cy = view.height / 2
  const width = Math.min(.12, .028 + 9 / R)
  // The haze follows the sun: the mean of the shader's atmosphere light around the limb circle.
  let lit = 1
  if (key.mode === 1) lit = .18
  else if (key.lighting) {
    const lon = view.longitude * D2R, lat = clamp(view.latitude, -POLE_LIMIT, POLE_LIMIT) * D2R
    const sl = Math.sin(lon), cl = Math.cos(lon), sp = Math.sin(lat), cp = Math.cos(lat)
    const sx = Math.cos(sun[1] * D2R) * Math.cos(sun[0] * D2R), sy = Math.cos(sun[1] * D2R) * Math.sin(sun[0] * D2R), sz = Math.sin(sun[1] * D2R)
    const east = -sl * sx + cl * sy, north = -sp * cl * sx - sp * sl * sy + cp * sz
    lit = 0
    for (let i = 0; i < 16; i++) lit += ss(-.22, .30, Math.cos(i * TAU / 16) * east + Math.sin(i * TAU / 16) * north) / 16
  }
  const gradient = ctx.createRadialGradient(cx, cy, R, cx, cy, R * (1 + width))
  const level = .10 + .90 * lit
  for (const t of [0, .12, .25, .4, .55, .75, 1]) {
    const alpha = Math.exp(-3.4 * t) * (1 - ss(.75, 1, t)) * level, k = Math.exp(-5 * t)
    const r = encode((.12 + .33 * k) * level), g = encode((.30 + .38 * k) * level), b = encode(level)
    gradient.addColorStop(t, `rgba(${r},${g},${b},${alpha.toFixed(3)})`)
  }
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.arc(cx, cy, R * (1 + width), 0, TAU)
  ctx.fill()
}

/** Meridians and parallels over the visible span only, in short great-circle chunks so d3 draws small circles right. */
function drawGrid(ctx: CanvasRenderingContext2D, path: ReturnType<typeof geoPath>, view: EarthView, stats: ShadeStats, step: number) {
  if (!(step > 0) || !(stats.latMax >= stats.latMin)) return
  const latLo = Math.max(-90, stats.latMin * R2D - step), latHi = Math.min(90, stats.latMax * R2D + step)
  const pole = stats.latMax * R2D > 89.5 || stats.latMin * R2D < -89.5 || stats.lonMax - stats.lonMin > 300 * D2R
  const lonLo = pole ? -180 : view.longitude + stats.lonMin * R2D - step, lonHi = pole ? 180 : view.longitude + stats.lonMax * R2D + step
  const wrap = (lon: number) => ((lon + 180) % 360 + 360) % 360 - 180
  const lines: number[][][] = [], majors: number[][][] = []
  const parallel = (lat: number, into: number[][][]) => {
    const n = clamp(Math.ceil((lonHi - lonLo) / Math.min(step, 2)), 1, 180), line: number[][] = []
    for (let i = 0; i <= n; i++) line.push([wrap(lonLo + (lonHi - lonLo) * i / n), lat])
    into.push(line)
  }
  const meridian = (lon: number, into: number[][][]) => {
    const n = clamp(Math.ceil((latHi - latLo) / Math.min(step, 2)), 1, 90), line: number[][] = []
    for (let i = 0; i <= n; i++) line.push([wrap(lon), latLo + (latHi - latLo) * i / n])
    into.push(line)
  }
  for (let k = Math.ceil(latLo / step), n = 0; k * step <= latHi && n < 90; k++, n++) if (k !== 0 && Math.abs(k * step) < 90) parallel(k * step, lines)
  for (let k = Math.ceil(lonLo / step), n = 0; k * step <= lonHi && n < 90; k++, n++) if (k !== 0) meridian(k * step, lines)
  if (latLo <= 0 && latHi >= 0) parallel(0, majors)
  if (pole || (lonLo <= 0 && lonHi >= 0)) meridian(0, majors)
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.strokeStyle = 'rgba(191,217,255,.25)'
  ctx.lineWidth = 1
  ctx.beginPath(); path({type: 'MultiLineString', coordinates: lines}); ctx.stroke()
  ctx.strokeStyle = 'rgba(191,217,255,.45)'
  ctx.lineWidth = 1.2
  ctx.beginPath(); path({type: 'MultiLineString', coordinates: majors}); ctx.stroke()
  ctx.restore()
}
