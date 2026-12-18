// One-channel coverage grids on the CPU: the archived cloud image of the Canvas fallback (canvasCloud.ts) and the
// modern water mask (Orbcraft's SolarWaterMask) share one box-filtered pyramid and one bilinear lookup, so both are
// resolved by the raster's footprint the way the WebGL renderer's mipmaps resolve them. Inputs are never written: level
// 0 of a pyramid is the caller's own array.
//
// Water mask layout (SolarWaterMask): an equirectangular 2:1 R8 grid, west to east from -180°, north row first,
// cell-centred; 255 is water (open sea and inland lakes and rivers alike), 0 dry land, values between are the
// linear water fraction of the cell. It decides the static base surface only: the hydro spill levels, basin
// experiments and the solver's wetting and drying keep their own rules on top of it.

export interface GrayLevel { w: number, h: number, data: Uint8Array }

/** Pyramids stop at this size, as the day image's does. */
const MIN_W = 64, MIN_H = 32

/** The box-filtered pyramid of a one-channel grid down to 64 × 32 (or an odd size). Level 0 is `data` itself. */
export function grayPyramid(data: Uint8Array, w: number, h: number): GrayLevel[] {
  if (!(w > 0 && h > 0) || data.length < w * h) throw new RangeError('Expected a one-channel grid of the given size')
  const levels: GrayLevel[] = [{w, h, data}]
  for (let s = levels[0]; s.w > MIN_W && s.h > MIN_H && !(s.w & 1) && !(s.h & 1); s = levels[levels.length - 1]) {
    const nw = s.w >> 1, nh = s.h >> 1, d = new Uint8Array(nw * nh)
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const a = 2 * y * s.w + 2 * x
      d[y * nw + x] = (s.data[a] + s.data[a + 1] + s.data[a + s.w] + s.data[a + s.w + 1] + 2) >> 2
    }
    levels.push({w: nw, h: nh, data: d})
  }
  return levels
}

/** Bilinear lookup at (u, v) in [0, 1]², wrapped in longitude and clamped at the poles (REPEAT / CLAMP_TO_EDGE). 0 … 255. */
export function grayTexel(l: GrayLevel, u: number, v: number): number {
  const w = l.w, h = l.h, d = l.data
  const x = u * w - .5, y = v * h - .5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0
  let xa = x0 % w
  if (xa < 0) xa += w
  const xb = xa + 1 === w ? 0 : xa + 1
  const ya = y0 < 0 ? 0 : y0 >= h ? h - 1 : y0, yb = y0 + 1 < 0 ? 0 : y0 + 1 >= h ? h - 1 : y0 + 1
  return (d[ya * w + xa] * (1 - fx) + d[ya * w + xb] * fx) * (1 - fy) + (d[yb * w + xa] * (1 - fx) + d[yb * w + xb] * fx) * fy
}

/**
 * The pyramid level whose cells are about one raster pixel: `pixelsPerRadian` raster pixels per radian of arc against a
 * level-0 grid `width` cells around the equator. The +.3 bias matches the day image's choice in canvasEarth.ts.
 */
export function grayLevelFor(levels: readonly GrayLevel[], width: number, pixelsPerRadian: number): GrayLevel {
  const lod = Math.log2(width / (2 * Math.PI) / Math.max(pixelsPerRadian, 1e-9))
  return levels[Math.max(0, Math.min(levels.length - 1, Math.round(lod + .3)))]
}

/** What a renderer needs of a SolarWaterMask (`@dajiaohuang/orbcraft/solar/surface`). */
export type WaterMask = Pick<import('@dajiaohuang/orbcraft/solar/surface').SolarWaterMask, 'width' | 'height' | 'data'>

/** Smallest and largest mask widths the renderers accept (the published levels run 512 … 8192). */
export const WATER_MASK_MIN = 512, WATER_MASK_MAX = 8192

/**
 * Why a water mask cannot be drawn, or '' when it can: a Uint8Array of exactly width × height cells, 2:1, between
 * WATER_MASK_MIN and the smaller of WATER_MASK_MAX and `limit` (the renderer's texture limit) wide.
 */
export function waterMaskProblem(mask: WaterMask, limit = WATER_MASK_MAX): string {
  const {width, height, data} = mask
  if (!(data instanceof Uint8Array)) return 'water mask data must be a Uint8Array'
  if (!(Number.isInteger(width) && Number.isInteger(height) && width === 2 * height)) return 'water mask must be 2:1 whole cells'
  if (width < WATER_MASK_MIN || width > Math.min(WATER_MASK_MAX, limit))
    return `water mask width ${width} is outside ${WATER_MASK_MIN} … ${Math.min(WATER_MASK_MAX, limit)}`
  if (data.length !== width * height) return `water mask holds ${data.length} cells, not ${width} × ${height}`
  return ''
}
