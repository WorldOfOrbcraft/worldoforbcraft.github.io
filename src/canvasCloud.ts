// The cloud layer of the Canvas 2D fallback (src/canvasEarth.ts) on the CPU: the archived cloud image (assets/surface/
// clouds.jpg, decoded at 1024 × 512 like the day image), carried by the air of the interactive forces exactly as the
// WebGL shader does it (src/earthShader.ts, "Clouds"). Each pixel reads the cloud from where the simulated wind brought
// its air from, the back-traced displacement of Orbcraft's surface transport, mapped by Orbcraft's advectedLonLat (the
// CPU twin of ocAdvectedRay); still air leaves the image where it is. Nothing here depends on wall time, and nothing is
// added that the image does not hold: the shader's sub-texel wisps (fbm noise past the 2k texture's resolution) are a
// display pattern and are left out.
import {advectedLonLat, type SurfaceTransport} from '@dajiaohuang/orbcraft/simulation/forces'
import {grayPyramid, grayTexel, type GrayLevel} from './coverage'

/** The archived cloud image and the size it is decoded to (one channel kept). */
export const CLOUD_FILE = 'clouds.jpg'
export const CLOUD_W = 1024, CLOUD_H = 512

const PI = Math.PI, TAU = PI * 2, R2D = 180 / PI
const clamp = (v: number, lo: number, hi: number) => v < lo ? lo : v > hi ? hi : v
const ss = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }

/** One level of the cloud pyramid: the shared one-channel layout of coverage.ts. */
export type CloudLevel = GrayLevel

/** The red channel of an RGBA image (the shader's R8 texture) and its box-filtered pyramid down to 64 × 32. The input is not written. */
export function cloudPyramid(rgba: ArrayLike<number>, w: number, h: number): CloudLevel[] {
  if (!(w > 0 && h > 0) || rgba.length < w * h * 4) throw new RangeError('Expected an RGBA image of the given size')
  const base = new Uint8Array(w * h)
  for (let i = 0; i < base.length; i++) base[i] = rgba[i * 4]
  return grayPyramid(base, w, h)
}

/** Bilinear lookup at (u, v) in [0, 1]², wrapped in longitude and clamped at the poles (REPEAT / CLAMP_TO_EDGE). 0 … 255. */
export const cloudTexel: (l: CloudLevel, u: number, v: number) => number = grayTexel

/** As in createEarth: the 2k cloud layer thins as the view resolves finer ground than it holds (pixels per radian). */
export const cloudFade = (ppr: number) => 1 - .6 * ss(350, 3000, ppr)

/** Bilinear lookup in a transport grid (same layout and wrapping as the force fields). */
function cell(a: Float32Array, w: number, h: number, u: number, v: number): number {
  const x = u * w - .5, y = v * h - .5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0
  let xa = x0 % w
  if (xa < 0) xa += w
  const xb = xa + 1 === w ? 0 : xa + 1
  const ya = y0 < 0 ? 0 : y0 >= h ? h - 1 : y0, yb = y0 + 1 < 0 ? 0 : y0 + 1 >= h ? h - 1 : y0 + 1
  return (a[ya * w + xa] * (1 - fx) + a[ya * w + xb] * fx) * (1 - fy) + (a[yb * w + xa] * (1 - fx) + a[yb * w + xb] * fx) * fy
}

/** True when a transport moves anything: the shader's `dot(back, back) > 0` anywhere on the grid. */
export function transportMoves(t: Pick<SurfaceTransport, 'east' | 'north'> | undefined): boolean {
  if (!t) return false
  const e = t.east, n = t.north
  for (let i = 0; i < e.length; i++) if (e[i] !== 0 || n[i] !== 0) return true
  return false
}

/** A transport ready for sampling: its grids and the cells whose bilinear neighbourhood moves anything. */
export interface CloudTransport extends Pick<SurfaceTransport, 'width' | 'height' | 'east' | 'north'> {
  /** 1 where a cell or one of its eight neighbours (wrapped in longitude) has a non-zero displacement. */
  moving: Uint8Array
}

/**
 * Prepares a transport for sampleCloud, once per transport revision: undefined when nothing moves (the image then lies
 * where it was observed), otherwise the grids and a dilated mask of moving cells, so still air costs one byte read per
 * pixel. `reuse` keeps the mask buffer between revisions. The transport is not written.
 */
export function prepareTransport(t: Pick<SurfaceTransport, 'width' | 'height' | 'east' | 'north'> | undefined,
                                 reuse?: Uint8Array): CloudTransport | undefined {
  if (!t || !transportMoves(t)) return undefined
  const {width: w, height: h, east, north} = t, n = w * h
  const moving = reuse && reuse.length === n ? reuse : new Uint8Array(n)
  moving.fill(0)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    if (east[i] === 0 && north[i] === 0) continue
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy
      if (yy < 0 || yy >= h) continue
      for (let dx = -1; dx <= 1; dx++) moving[yy * w + (x + dx + w) % w] = 1
    }
  }
  return {width: w, height: h, east, north, moving}
}

/** What one frame of the cloud layer needs; built once per raster, not per pixel. */
export interface CloudFrame {
  /** The pyramid level resolved by the raster's footprint. */
  level: CloudLevel
  /** Slider opacity times cloudFade, 0 … 1. */
  opacity: number
  /** The air's back-trace from prepareTransport, only when it moves something. */
  transport?: CloudTransport
  /** The body-fixed sun direction when the cloud shadow is drawn (lit natural view), else undefined. */
  shadowSun?: readonly [number, number, number]
}

export interface CloudSample {
  /** Coverage over the ground, the shader's cloudA (≤ .97). */
  alpha: number
  /** smoothstep(.10, .80, image), the shader's dens. */
  density: number
  /** The shadow cast by the cloud a little towards the sun, before the day factor (the shader's sd). */
  shadow: number
  /** Where on the image this pixel's air came from, degrees (east-positive longitude, north-positive latitude). */
  lon: number
  lat: number
}

const origin = new Float64Array(2)
/** Fresh output for sampleCloud. */
export const cloudSample = (): CloudSample => ({alpha: 0, density: 0, shadow: 0, lon: 0, lat: 0})

/**
 * The cloud over the body-fixed unit direction (x, y, z) at longitude lonR and latitude latR (radians, of that same
 * direction). Writes `out` and returns its alpha. Same order of operations as the shader: back-trace, image, density,
 * opacity, then the shadow sample offset by .0157 rad towards the sun.
 */
export function sampleCloud(f: CloudFrame, x: number, y: number, z: number, lonR: number, latR: number, out: CloudSample): number {
  let lon = lonR * R2D, lat = latR * R2D
  let cx = x, cy = y, cz = z
  const t = f.transport
  if (t) {
    const u = lonR / TAU + .5, v = .5 - latR / PI
    // The cell under the pixel; its dilated flag covers every node the bilinear lookup reads.
    let cx0 = Math.floor(u * t.width) % t.width
    if (cx0 < 0) cx0 += t.width
    const cy0 = clamp(Math.floor(v * t.height), 0, t.height - 1)
    const be = t.moving[cy0 * t.width + cx0] ? cell(t.east, t.width, t.height, u, v) : 0
    const bn = be !== 0 || t.moving[cy0 * t.width + cx0] ? cell(t.north, t.width, t.height, u, v) : 0
    if (be !== 0 || bn !== 0) {
      advectedLonLat(lon, lat, be, bn, origin)
      lon = origin[0]; lat = origin[1]
      const lr = lon / R2D, pr = lat / R2D, cp = Math.cos(pr)
      cx = cp * Math.cos(lr); cy = cp * Math.sin(lr); cz = Math.sin(pr)
    }
  }
  out.lon = lon; out.lat = lat
  const base = cloudTexel(f.level, lon / 360 + .5, .5 - lat / 180) / 255
  const dens = ss(.10, .80, base)
  out.density = dens
  out.alpha = clamp(dens * f.opacity, 0, .97)
  out.shadow = 0
  const L = f.shadowSun
  if (L) {
    // The shader's normalize(c + .0157 (L - (L·c) c)). Away from the poles the step (≤ .0157 rad) is taken in the
    // tangent plane, east and north; below 75.5° of latitude that differs from the exact point by under .0157² tan(lat) / 2
    // ≈ 5e-4 rad, a tenth of a texel. Nearer the poles the exact point is taken.
    let su: number, sv: number
    const rho = Math.sqrt(cx * cx + cy * cy)
    if (rho > .25) {
      const dE = .0157 * (L[1] * cx - L[0] * cy) / rho, dN = .0157 * (L[2] * rho - cz * (L[0] * cx + L[1] * cy) / rho)
      su = (lon / R2D + dE / rho) / TAU + .5; sv = .5 - (lat / R2D + dN) / PI
    } else {
      const k = L[0] * cx + L[1] * cy + L[2] * cz
      let sx = cx + .0157 * (L[0] - k * cx), sy = cy + .0157 * (L[1] - k * cy), sz = cz + .0157 * (L[2] - k * cz)
      const n = Math.hypot(sx, sy, sz) || 1
      sx /= n; sy /= n; sz /= n
      su = Math.atan2(sy, sx) / TAU + .5; sv = .5 - Math.asin(clamp(sz, -1, 1)) / PI
    }
    out.shadow = ss(.10, .80, cloudTexel(f.level, su, sv) / 255) * f.opacity
  }
  return out.alpha
}
