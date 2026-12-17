// Shared constants and readers for the hydro build and verification tools (run with Bun).
import {createHash} from 'node:crypto'
import {openSync, readSync, closeSync, statSync} from 'node:fs'
import {inflateSync} from 'node:zlib'

export const WIDTH = 21600, HEIGHT = 10800, TILE = 432, COLUMNS = 50, ROWS = 25, OVERVIEW_FACTOR = 10
export const NODATA = -32768, UNREACHED = 32767
/** Deep-water seed component: cells joined to an anchor through terrain at or below this level. */
export const SEED_COMPONENT_MAX_M = -1000
/** Abyssal anchors, one per ocean; each must sample at or below SEED_COMPONENT_MAX_M. [lon, lat] */
export const ANCHORS: Record<string, [number, number]> = {
  'Pacific, central equatorial': [-150, 0],
  'Atlantic, Sargasso abyssal plain': [-60, 30],
  'Indian, central basin': [80, -20],
  'Southern, Weddell-Enderby abyss': [0, -60],
  'Arctic, near North Pole': [0, 89.9],
}

export function cellOf(lon: number, lat: number) {
  const u = (((lon + 180) % 360) + 360) % 360
  const col = Math.min(WIDTH - 1, Math.floor(u * WIDTH / 360)), row = Math.min(HEIGHT - 1, Math.floor((90 - lat) * HEIGHT / 180))
  return {col, row, index: row * WIDTH + col}
}

export function centreOf(col: number, row: number) {
  return [-180 + (col + .5) * 360 / WIDTH, 90 - (row + .5) * 180 / HEIGHT]
}

export function sha256File(path: string) {
  const hash = createHash('sha256'), fd = openSync(path, 'r'), buf = Buffer.allocUnsafe(1 << 24)
  try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) hash.update(buf.subarray(0, n)) } finally { closeSync(fd) }
  return hash.digest('hex')
}

/** Round half to even, as numpy.round and the site's elevation build do. */
export function roundHalfEven(v: number) {
  const r = Math.round(v)
  return r - v === .5 && (r & 1) ? r - 1 : r
}

interface Ifd {[tag: number]: number[] | string}

function readIfd(fd: number): Ifd {
  const head = Buffer.alloc(8)
  readSync(fd, head, 0, 8, 0)
  if (head.toString('latin1', 0, 2) !== 'II' || head.readUInt16LE(2) !== 42) throw Error('Expected a little-endian classic TIFF')
  const offset = head.readUInt32LE(4), countBuf = Buffer.alloc(2)
  readSync(fd, countBuf, 0, 2, offset)
  const count = countBuf.readUInt16LE(0), entries = Buffer.alloc(count * 12)
  readSync(fd, entries, 0, entries.length, offset + 2)
  const sizes: Record<number, number> = {1: 1, 2: 1, 3: 2, 4: 4, 12: 8, 16: 8}
  const ifd: Ifd = {}
  for (let i = 0; i < count; i++) {
    const e = entries.subarray(i * 12, i * 12 + 12), tag = e.readUInt16LE(0), type = e.readUInt16LE(2), n = e.readUInt32LE(4)
    const bytes = sizes[type] * n
    if (!bytes) throw Error(`Unsupported TIFF type ${type} for tag ${tag}`)
    let data = e.subarray(8, 12)
    if (bytes > 4) { data = Buffer.alloc(bytes); readSync(fd, data, 0, bytes, e.readUInt32LE(8)) }
    if (type === 2) { ifd[tag] = data.toString('latin1', 0, n).replace(/\0+$/, ''); continue }
    const values: number[] = []
    for (let k = 0; k < n; k++) values.push(type === 3 ? data.readUInt16LE(2 * k) : type === 4 ? data.readUInt32LE(4 * k) : data.readDoubleLE(8 * k))
    ifd[tag] = values
  }
  return ifd
}

export interface SourceInfo {
  path: string; bytes: number; sha256: string; nodata: number; maxQuantizationErrorM: number
  sourceNoDataCells: number; rangeM: [number, number]; pixelScaleDeg: number[]; tiePoint: number[]; description: string
}

/**
 * Decode NOAA's ETOPO 2022 60" surface GeoTIFF (Float32, deflate, floating-point
 * predictor, 256 px tiles) at full resolution into Int16 metres, rounded half to even.
 * The TIFF's single IFD is the full-resolution image; no overview is read.
 */
export function readEtopoInt16(path: string): {heights: Int16Array; info: SourceInfo} {
  const fd = openSync(path, 'r')
  try {
    const t = readIfd(fd), num = (tag: number) => (t[tag] as number[])[0]
    const pixelScale = t[33550] as number[], tie = t[33922] as number[], nodata = Number(t[42113] as string)
    const checks: [string, boolean][] = [
      ['size', num(256) === WIDTH && num(257) === HEIGHT], ['float32', num(258) === 32 && num(339) === 3],
      ['deflate', num(259) === 8], ['predictor 3', num(317) === 3], ['single band', num(277) === 1],
      ['tiles', num(322) === 256 && num(323) === 256], ['nodata', nodata === -99999],
      ['pixel-is-area grid', Math.abs(pixelScale[0] - 1 / 60) < 1e-12 && Math.abs(pixelScale[1] - 1 / 60) < 1e-12
        && tie[3] === -180 && tie[4] === 90 && tie[0] === 0 && tie[1] === 0],
    ]
    const failed = checks.filter(([, ok]) => !ok).map(([name]) => name)
    if (failed.length) throw Error(`Unexpected source GeoTIFF: ${failed.join(', ')}`)
    const offsets = t[324] as number[], counts = t[325] as number[], tw = 256, across = Math.ceil(WIDTH / tw), down = Math.ceil(HEIGHT / tw)
    if (offsets.length !== across * down) throw Error('Unexpected tile count')
    const heights = new Int16Array(WIDTH * HEIGHT), le = new Uint8Array(tw * 4), f32 = new Float32Array(le.buffer)
    let maxErr = 0, missing = 0, lo = Infinity, hi = -Infinity
    let raw = Buffer.alloc(0)
    for (let ty = 0; ty < down; ty++) for (let tx = 0; tx < across; tx++) {
      const k = ty * across + tx
      if (raw.length < counts[k]) raw = Buffer.alloc(counts[k])
      readSync(fd, raw, 0, counts[k], offsets[k])
      const tile = inflateSync(raw.subarray(0, counts[k]))
      if (tile.length !== tw * tw * 4) throw Error(`Tile ${k} inflated to ${tile.length} bytes`)
      const rows = Math.min(tw, HEIGHT - ty * tw), cols = Math.min(tw, WIDTH - tx * tw)
      for (let r = 0; r < rows; r++) {
        const b = tile.subarray(r * tw * 4, (r + 1) * tw * 4)
        for (let i = 1; i < b.length; i++) b[i] = (b[i] + b[i - 1]) & 255
        for (let j = 0; j < tw; j++) { le[4 * j + 3] = b[j]; le[4 * j + 2] = b[tw + j]; le[4 * j + 1] = b[2 * tw + j]; le[4 * j] = b[3 * tw + j] }
        const base = (ty * tw + r) * WIDTH + tx * tw
        for (let j = 0; j < cols; j++) {
          const v = f32[j]
          if (v === nodata) { heights[base + j] = NODATA; missing++; continue }
          if (!(v > -32767.5 && v < 32766.5)) throw Error(`Source value ${v} outside the Int16 range`)
          const q = roundHalfEven(v), e = Math.abs(v - q)
          if (e > maxErr) maxErr = e
          if (q < lo) lo = q
          if (q > hi) hi = q
          heights[base + j] = q
        }
      }
    }
    const info: SourceInfo = {
      path, bytes: statSync(path).size, sha256: sha256File(path), nodata, maxQuantizationErrorM: maxErr,
      sourceNoDataCells: missing, rangeM: [lo, hi], pixelScaleDeg: pixelScale, tiePoint: tie, description: String(t[270] ?? ''),
    }
    return {heights, info}
  } finally { closeSync(fd) }
}

/** Two Int16 little-endian planes, heights then spill levels, for the rectangle starting at (x0, y0). */
export function packPlanes(heights: Int16Array, spill: Int16Array, gridWidth: number, x0: number, y0: number, w: number, h: number) {
  const out = new Int16Array(2 * w * h)
  for (let r = 0; r < h; r++) {
    const src = (y0 + r) * gridWidth + x0
    out.set(heights.subarray(src, src + w), r * w)
    out.set(spill.subarray(src, src + w), w * h + r * w)
  }
  return Buffer.from(out.buffer) // host is little-endian (checked by the build)
}
