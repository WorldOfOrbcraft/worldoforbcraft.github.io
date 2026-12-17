// Fine detail for the Earth canvas: the static sea-water connectivity (hydro) at 600″ and in a 60″ window, a fine DEM
// window, fine day and night imagery windows and an optional basin-zone mask with two local water levels. The caller
// owns all data and its scheduling; this module only keeps GPU copies of what it is given, keyed by identity: the same
// array, window object or canvas is never uploaded twice, and a layer that is no longer given is released at once.
// Every grid is cell-centred, north up, east-positive longitude: cell (i, j) samples
// lon = west + (i + .5)·(east − west)/width, lat = north − (j + .5)·(north − south)/height. `east` may exceed 180.
// Inputs are never written; NaN or nodata cells fall back to the next coarser layer in the shader.
import type {HydroWindow} from './hydro'

export type DetailBounds = readonly [west: number, south: number, east: number, north: number]

export interface EarthDetails {
  /** The whole-globe hydro overview (2160 × 1080 at 600″). */
  hydro?: HydroWindow
  /** A 60″ window of the same format (heights and spill levels, metres). */
  regional?: HydroWindow
  /** Fine relief, metres on the same vertical datum; NaN where missing. */
  fine?: {bounds: DetailBounds, width: number, height: number, values: Float32Array}
  /** Fine imagery, cell-centred RGBA canvases; transparent pixels carry no data. */
  day?: {bounds: DetailBounds, image: HTMLCanvasElement}
  night?: {bounds: DetailBounds, image: HTMLCanvasElement}
  /**
   * Interactive basins: per cell 0 keeps the ocean rule (`spill <= seaLevel`), 1 and 2 flood by height against
   * `levels[0]` and `levels[1]` (metres) instead. Display of an authored scenario, not a hydrological model.
   */
  basin?: {bounds: DetailBounds, width: number, height: number, zones: Uint8Array, levels: readonly [number, number]}
}

export type DetailLayer = 'hydro' | 'regional' | 'fine' | 'day' | 'night' | 'basin'

export interface EarthDetailStats {
  /** False when the device lacks 16 fragment texture units or the detail shader did not link. */
  supported: boolean
  /** Layers resident on the GPU with their grid size and bytes (level 0, plus mipmaps for imagery). */
  layers: Partial<Record<DetailLayer, {width: number, height: number, bytes: number}>>
  bytes: number
  /** Texture uploads since creation; constant while the same inputs are passed again. */
  uploads: number
  /** Inputs refused, with the reason (shape, size or texture limits). */
  rejected: Partial<Record<DetailLayer, string>>
}

/** Texture units of the detail layers; units 0–10 belong to the base renderer. */
export const DETAIL_UNITS = {hydro: 11, regional: 12, fine: 13, imagery: 14, basin: 15} as const
export const DETAIL_UNITS_REQUIRED = 16
/** Slots of the per-layer uniform arrays `uBox` / `uGridSz`. */
export const DETAIL_SLOTS: Readonly<Record<DetailLayer, number>> = {hydro: 0, regional: 1, fine: 2, day: 3, night: 4, basin: 5}
export const HYDRO_NODATA = -32768
export const HYDRO_UNREACHED = 32767
/** Stand-in for missing fine samples on the GPU (R32F has no reliable NaN test across drivers). */
export const FINE_MISSING_VALUE = -1e30

/** Validate a window's bounds: finite, south < north within ±90, 0 < east − west ≤ 360. Returns a reason or ''. */
export function checkBounds(bounds: unknown): string {
  if (!Array.isArray(bounds) && !(bounds && typeof bounds === 'object' && 'length' in bounds)) return 'bounds missing'
  const b = bounds as readonly number[]
  if (b.length !== 4 || !b.every(Number.isFinite)) return 'bounds must be four finite numbers'
  const [west, south, east, north] = b
  if (!(south >= -90 && north <= 90 && south < north)) return 'bounds need south < north within ±90'
  if (!(east > west && east - west <= 360)) return 'bounds need 0 < east − west ≤ 360'
  return ''
}

/** Window-relative cell coordinates of a point (x east, y south, cell centres at .5), and whether it is inside. */
export function windowCell(bounds: DetailBounds, width: number, height: number, lon: number, lat: number) {
  const [west, south, east, north] = bounds
  let dx = lon - west
  dx -= 360 * Math.floor(dx / 360)
  const fx = dx / (east - west), fy = (north - lat) / (north - south)
  return {x: fx * width, y: fy * height, inside: fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1}
}

/** Heights and spill interleaved for one RG16I texture. The window's own arrays are not touched. */
export function interleaveHydro(window: HydroWindow): Int16Array {
  const n = window.width * window.height
  const out = new Int16Array(n * 2)
  const h = window.heights, s = window.spill
  for (let i = 0, j = 0; i < n; i++, j += 2) { out[j] = h[i]; out[j + 1] = s[i] }
  return out
}

/**
 * Mean run length of repeated values along rows (x) and columns (y), over pairs where both cells hold data. A window
 * sampled finer than its source repeats each source value (nearest), and the hillshade must difference over at least
 * that spacing or it draws the repeats as terraces. About 1 for data at its native spacing.
 */
export function repeatSpacing(values: Float32Array, width: number, height: number): {x: number, y: number} {
  let px = 0, cx = 0, py = 0, cy = 0
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const v = values[row + x]
      if (!Number.isFinite(v)) continue
      if (x + 1 < width) { const r = values[row + x + 1]; if (Number.isFinite(r)) { px++; if (r !== v) cx++ } }
      if (y + 1 < height) { const b = values[row + width + x]; if (Number.isFinite(b)) { py++; if (b !== v) cy++ } }
    }
  }
  return {x: px ? Math.min(px / Math.max(cx, 1), width) : 1, y: py ? Math.min(py / Math.max(cy, 1), height) : 1}
}

/** Fine values with NaN (and ±Infinity) replaced by FINE_MISSING_VALUE, in a new array. */
export function fineTexels(values: Float32Array): Float32Array {
  const out = new Float32Array(values.length)
  for (let i = 0; i < values.length; i++) { const v = values[i]; out[i] = Number.isFinite(v) ? v : FINE_MISSING_VALUE }
  return out
}

export function checkHydro(window: HydroWindow | undefined, maxTexture: number): string {
  if (!window) return ''
  const why = checkBounds(window.bounds)
  if (why) return why
  const {width, height} = window
  if (!(Number.isInteger(width) && Number.isInteger(height) && width > 1 && height > 1)) return 'width and height must be integers above 1'
  if (!(window.heights instanceof Int16Array) || !(window.spill instanceof Int16Array)) return 'heights and spill must be Int16Array'
  if (window.heights.length !== width * height || window.spill.length !== width * height) return 'heights and spill must hold width × height cells'
  if (width > maxTexture || height > maxTexture) return `${width} × ${height} exceeds MAX_TEXTURE_SIZE ${maxTexture}`
  return ''
}

export function checkGrid(grid: {bounds: DetailBounds, width: number, height: number} | undefined, data: ArrayLike<number> | undefined, maxTexture: number): string {
  if (!grid) return ''
  const why = checkBounds(grid.bounds)
  if (why) return why
  const {width, height} = grid
  if (!(Number.isInteger(width) && Number.isInteger(height) && width > 1 && height > 1)) return 'width and height must be integers above 1'
  if (!data || data.length !== width * height) return 'data must hold width × height cells'
  if (width > maxTexture || height > maxTexture) return `${width} × ${height} exceeds MAX_TEXTURE_SIZE ${maxTexture}`
  return ''
}

/**
 * CPU reference of the shader's ocean rule: the bilinear blend, with weights (fx, fy), of "spill <= level" over the
 * four cells around a point (west-north, east-north, west-south, east-south) is at least one half, and the (finer)
 * height there is at or below the level. Missing and unreached spill never connect. The shader mirrors it.
 */
export function oceanWet(height: number, spill: readonly [number, number, number, number], level: number, fx = .5, fy = .5): boolean {
  const s = spill.map(v => v !== HYDRO_NODATA && v !== HYDRO_UNREACHED && v <= level ? 1 : 0)
  const share = (s[0] * (1 - fx) + s[1] * fx) * (1 - fy) + (s[2] * (1 - fx) + s[3] * fx) * fy
  return share >= .5 && height <= level
}

/** Vertical exaggeration of the hillshade for a DEM of `cellMetres` spacing: 1 at ≤100 m, 7 for the 39 km overview. */
export function reliefExaggeration(cellMetres: number): number {
  return Math.min(7, Math.max(1, 1 + .7 * Math.log2(Math.max(cellMetres, 1) / 100)))
}

const WINDOW_LAYERS: Array<'hydro' | 'regional'> = ['hydro', 'regional']

/** GPU copies of the detail layers. `gl` must be WebGL 2; nothing here draws. */
export function createDetailTextures(gl: WebGL2RenderingContext, maxTexture: number) {
  type Slot = {texture: WebGLTexture | null, key: unknown[], width: number, height: number, bytes: number}
  const slots: Partial<Record<'hydro' | 'regional' | 'fine' | 'basin', Slot>> = {}
  let imagery: {texture: WebGLTexture | null, width: number, height: number, day?: HTMLCanvasElement, night?: HTMLCanvasElement,
    daySize: [number, number], nightSize: [number, number], bytes: number} | undefined
  let uploads = 0
  const rejected: EarthDetailStats['rejected'] = {}
  const warned = new Set<string>()
  // Window edges in degrees as given (float64); the shader gets them relative to the view centre each frame.
  const edges = new Float64Array(24)
  const box = new Float32Array(24), size = new Float32Array(24)
  const levels = new Float32Array(2)
  /** Ground spacing of the fine window's source samples, metres (see repeatSpacing). */
  let fineSourceM = 0
  const image = new Float32Array(4)

  // Stand-ins keep every typed sampler complete: WebGL refuses a draw whose integer sampler sees a float texture.
  // Their (zero) contents are never read: a slot without data is flagged absent in uGridSz.
  function standIn(target: number, internal: number) {
    const t = gl.createTexture()
    gl.bindTexture(target, t)
    if (target === gl.TEXTURE_2D_ARRAY) gl.texStorage3D(target, 1, internal, 1, 1, 1)
    else gl.texStorage2D(target, 1, internal, 1, 1)
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    return t
  }
  gl.activeTexture(gl.TEXTURE0 + DETAIL_UNITS.hydro)
  const intStandIn = standIn(gl.TEXTURE_2D, gl.RG16I)
  const uintStandIn = standIn(gl.TEXTURE_2D, gl.R8UI)
  const floatStandIn = standIn(gl.TEXTURE_2D, gl.R32F)
  const arrayStandIn = standIn(gl.TEXTURE_2D_ARRAY, gl.RGBA8)

  function warn(layer: DetailLayer, reason: string) {
    rejected[layer] = reason
    if (warned.has(layer + reason)) return
    warned.add(layer + reason)
    console.warn(`Earth detail ${layer} ignored: ${reason}`)
  }

  function drop(name: keyof typeof slots) {
    const s = slots[name]
    if (s?.texture) gl.deleteTexture(s.texture)
    delete slots[name]
  }

  const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i])

  function grid(name: keyof typeof slots, unit: number, key: unknown[], width: number, height: number,
                internal: number, format: number, type: number, bytesPerCell: number, data: () => ArrayBufferView) {
    const s = slots[name]
    if (s && same(s.key, key)) return
    drop(name)
    const t = gl.createTexture()
    if (!t) return
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, width, height)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, format, type, data())
    // Exact cells: the shader interpolates itself (integer and 32-bit float textures do not filter everywhere).
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    uploads++
    slots[name] = {texture: t, key, width, height, bytes: width * height * bytesPerCell}
  }

  function updateImagery(day: EarthDetails['day'], night: EarthDetails['night']) {
    const ok = (layer: 'day' | 'night', v: EarthDetails['day']) => {
      if (!v) { delete rejected[layer]; return undefined }
      const why = checkBounds(v.bounds) || (!(v.image?.width > 0 && v.image?.height > 0) ? 'image has no pixels'
        : v.image.width > maxTexture || v.image.height > maxTexture ? 'image exceeds MAX_TEXTURE_SIZE' : '')
      if (why) { warn(layer, why); return undefined }
      delete rejected[layer]
      return v.image
    }
    const d = ok('day', day), n = ok('night', night)
    if (!d && !n) {
      if (imagery?.texture) gl.deleteTexture(imagery.texture)
      imagery = undefined
      return
    }
    const dSize: [number, number] = d ? [d.width, d.height] : [0, 0], nSize: [number, number] = n ? [n.width, n.height] : [0, 0]
    if (imagery && imagery.day === d && imagery.night === n && imagery.daySize[0] === dSize[0] && imagery.daySize[1] === dSize[1]
      && imagery.nightSize[0] === nSize[0] && imagery.nightSize[1] === nSize[1]) return
    const width = Math.max(dSize[0], nSize[0]), height = Math.max(dSize[1], nSize[1])
    const levelsCount = Math.floor(Math.log2(Math.max(width, height))) + 1
    // One array texture holds both, so the pair costs a single unit; a size change reallocates it.
    let t = imagery?.texture ?? null
    if (!imagery || imagery.width !== width || imagery.height !== height) {
      if (t) gl.deleteTexture(t)
      t = gl.createTexture()
      if (!t) { imagery = undefined; return }
      gl.activeTexture(gl.TEXTURE0 + DETAIL_UNITS.imagery)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t)
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levelsCount, gl.RGBA8, width, height, 2)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      imagery = {texture: t, width, height, daySize: [0, 0], nightSize: [0, 0], bytes: Math.round(width * height * 2 * 4 * 4 / 3)}
    }
    gl.activeTexture(gl.TEXTURE0 + DETAIL_UNITS.imagery)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    // Premultiplied, so that mipmaps do not darken the edges of the data towards its transparent no-data pixels.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
    if (d && (imagery!.day !== d || imagery!.daySize[0] !== dSize[0] || imagery!.daySize[1] !== dSize[1])) {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, d.width, d.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, d)
      uploads++
    }
    if (n && (imagery!.night !== n || imagery!.nightSize[0] !== nSize[0] || imagery!.nightSize[1] !== nSize[1])) {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 1, n.width, n.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, n)
      uploads++
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
    imagery = {...imagery!, day: d, night: n, daySize: dSize, nightSize: nSize}
  }

  function update(details: EarthDetails | undefined) {
    const d = details ?? {}
    for (const name of WINDOW_LAYERS) {
      const w = d[name]
      const why = checkHydro(w, maxTexture)
      if (!w || why) { if (why) warn(name, why); else delete rejected[name]; drop(name); continue }
      delete rejected[name]
      grid(name, DETAIL_UNITS[name], [w, w.heights, w.spill, w.width, w.height, ...w.bounds], w.width, w.height,
        gl.RG16I, gl.RG_INTEGER, gl.SHORT, 4, () => interleaveHydro(w))
    }
    const f = d.fine
    const fineWhy = checkGrid(f, f?.values, maxTexture) || (f && !(f.values instanceof Float32Array) ? 'values must be Float32Array' : '')
    if (!f || fineWhy) { if (fineWhy) warn('fine', fineWhy); else delete rejected.fine; drop('fine') }
    else {
      delete rejected.fine
      grid('fine', DETAIL_UNITS.fine, [f.values, f.width, f.height, ...f.bounds], f.width, f.height,
        gl.R32F, gl.RED, gl.FLOAT, 4, () => {
          const r = repeatSpacing(f.values, f.width, f.height)
          const [w, s, e, n] = f.bounds, metresPerDegree = Math.PI / 180 * 6371008.8
          fineSourceM = Math.max((n - s) / f.height * r.y, (e - w) / f.width * r.x * Math.cos((s + n) / 2 * Math.PI / 180)) * metresPerDegree
          return fineTexels(f.values)
        })
    }
    const b = d.basin
    const basinWhy = checkGrid(b, b?.zones, maxTexture) || (b && !(b.zones instanceof Uint8Array) ? 'zones must be Uint8Array'
      : b && !(b.levels && b.levels.length === 2) ? 'levels must be two numbers' : '')
    if (!b || basinWhy) { if (basinWhy) warn('basin', basinWhy); else delete rejected.basin; drop('basin') }
    else {
      delete rejected.basin
      grid('basin', DETAIL_UNITS.basin, [b.zones, b.width, b.height, ...b.bounds], b.width, b.height,
        gl.R8UI, gl.RED_INTEGER, gl.UNSIGNED_BYTE, 1, () => b.zones)
    }
    updateImagery(d.day, d.night)

    // Uniforms: bounds per slot, and (width, height, present, wraps) per slot; levels and the imagery layer size.
    edges.fill(0); size.fill(0)
    const put = (slot: number, bounds: DetailBounds, w: number, h: number, wraps: boolean) => {
      edges.set(bounds, slot * 4)
      size.set([w, h, 1, wraps ? 1 : 0], slot * 4)
    }
    for (const name of WINDOW_LAYERS) {
      const s = slots[name], w = d[name]
      if (s && w) put(DETAIL_SLOTS[name], w.bounds, w.width, w.height, w.bounds[2] - w.bounds[0] >= 360)
    }
    if (slots.fine && f) put(DETAIL_SLOTS.fine, f.bounds, f.width, f.height, false)
    if (slots.basin && b) {
      put(DETAIL_SLOTS.basin, b.bounds, b.width, b.height, false)
      levels[0] = Number.isFinite(b.levels[0]) ? b.levels[0] : 0
      levels[1] = Number.isFinite(b.levels[1]) ? b.levels[1] : 0
    }
    if (imagery) {
      if (imagery.day && d.day) put(DETAIL_SLOTS.day, d.day.bounds, imagery.daySize[0], imagery.daySize[1], false)
      if (imagery.night && d.night) put(DETAIL_SLOTS.night, d.night.bounds, imagery.nightSize[0], imagery.nightSize[1], false)
      image[0] = imagery.width; image[1] = imagery.height
    } else { image[0] = 1; image[1] = 1 }
  }

  /**
   * Window edges relative to a reference point (the view centre), computed in float64: west wrapped into [−180, 180),
   * so that the shader works with small angles near the view and float32 keeps sub-metre steps at any zoom.
   */
  function relativeTo(lon0: number, lat0: number): Float32Array {
    for (let k = 0; k < 6; k++) {
      const o = k * 4
      if (!size[o + 2]) { box[o] = box[o + 1] = box[o + 2] = box[o + 3] = 0; continue }
      let west = edges[o] - lon0
      west -= 360 * Math.floor((west + 180) / 360)
      box[o] = west
      box[o + 1] = edges[o + 1] - lat0
      box[o + 2] = west + (edges[o + 2] - edges[o])
      box[o + 3] = edges[o + 3] - lat0
    }
    return box
  }

  function bind() {
    const unit = (u: number, target: number, t: WebGLTexture | null | undefined, fallback: WebGLTexture | null) => {
      gl.activeTexture(gl.TEXTURE0 + u)
      gl.bindTexture(target, t ?? fallback)
    }
    unit(DETAIL_UNITS.hydro, gl.TEXTURE_2D, slots.hydro?.texture, intStandIn)
    unit(DETAIL_UNITS.regional, gl.TEXTURE_2D, slots.regional?.texture, intStandIn)
    unit(DETAIL_UNITS.fine, gl.TEXTURE_2D, slots.fine?.texture, floatStandIn)
    unit(DETAIL_UNITS.imagery, gl.TEXTURE_2D_ARRAY, imagery?.texture, arrayStandIn)
    unit(DETAIL_UNITS.basin, gl.TEXTURE_2D, slots.basin?.texture, uintStandIn)
  }

  function stats(supported: boolean): EarthDetailStats {
    const layers: EarthDetailStats['layers'] = {}
    let bytes = 0
    for (const [name, s] of Object.entries(slots) as Array<[keyof typeof slots, Slot]>) {
      layers[name] = {width: s.width, height: s.height, bytes: s.bytes}
      bytes += s.bytes
    }
    if (imagery) {
      if (imagery.day) layers.day = {width: imagery.daySize[0], height: imagery.daySize[1], bytes: imagery.bytes / 2}
      if (imagery.night) layers.night = {width: imagery.nightSize[0], height: imagery.nightSize[1], bytes: imagery.bytes / 2}
      bytes += imagery.bytes
    }
    return {supported, layers, bytes, uploads, rejected: {...rejected}}
  }

  function dispose(deleteObjects: boolean) {
    if (deleteObjects) {
      for (const s of Object.values(slots)) if (s?.texture) gl.deleteTexture(s.texture)
      if (imagery?.texture) gl.deleteTexture(imagery.texture)
      for (const t of [intStandIn, uintStandIn, floatStandIn, arrayStandIn]) if (t) gl.deleteTexture(t)
    }
    for (const k of Object.keys(slots) as Array<keyof typeof slots>) delete slots[k]
    imagery = undefined
  }

  return {update, bind, stats, dispose, relativeTo, uniforms: {size, levels, image}, fineSourceMetres: () => slots.fine ? fineSourceM : 0}
}

export type DetailTextures = ReturnType<typeof createDetailTextures>
