// Tile encoder for the coast build; the layout, decoder and tile planner live in src/fineCoasts.ts and are imported here,
// so the build, its verifier, the tests and the browser all read one definition.
import {FORMAT_VERSION, LEVELS, MAGIC, type FineCoastLevel} from '../../src/fineCoasts'
export {decodeTile, tilesFor, levelFor, columnsOf, rowsOf, tileKey, isCoastClass, isLakeClass, unzigzag, LEVELS, MAGIC, MICRO, RIVER_BIT, FORMAT_VERSION, HEADER_BYTES, type DecodedTile} from '../../src/fineCoasts'
export type LevelId = FineCoastLevel

export const zigzag = (v: number) => v >= 0 ? v * 2 : -v * 2 - 1

export class ByteWriter {
  private buf = new Uint8Array(1 << 16)
  length = 0
  private room(n: number) {
    if (this.length + n <= this.buf.length) return
    let size = this.buf.length * 2
    while (size < this.length + n) size *= 2
    const next = new Uint8Array(size); next.set(this.buf.subarray(0, this.length)); this.buf = next
  }
  u8(v: number) { this.room(1); this.buf[this.length++] = v }
  u16(v: number) { this.room(2); this.buf[this.length++] = v & 255; this.buf[this.length++] = v >>> 8 }
  u32(v: number) { this.room(4); for (let i = 0; i < 4; i++) this.buf[this.length++] = (v >>> (8 * i)) & 255 }
  /** Unsigned LEB128 up to 2^53. */
  varint(v: number) {
    if (!Number.isSafeInteger(v) || v < 0) throw RangeError(`varint ${v}`)
    this.room(8)
    while (v >= 128) { this.buf[this.length++] = (v % 128) | 128; v = Math.floor(v / 128) }
    this.buf[this.length++] = v
  }
  bytes() { return this.buf.slice(0, this.length) }
}

export interface Piece {cls: number; id: number; points: number[]}

/** Payload (little-endian): 24-byte header (magic, version, level char, col, row, tile degrees, pieces, points, 0),
 * per piece u8 class, varint GSHHG id, varint point count; then zigzag LEB128 deltas of all longitudes, then of all
 * latitudes, running through every point of the tile from the tile's north-west corner, in micro-degrees. */
export function encodeTile(level: LevelId, col: number, row: number, pieces: Piece[]): Uint8Array {
  const degrees = LEVELS[level].tileDegrees, size = degrees * 1_000_000
  const w = new ByteWriter()
  const total = pieces.reduce((n, p) => n + p.points.length / 2, 0)
  w.u32(MAGIC); w.u8(FORMAT_VERSION); w.u8(level.charCodeAt(0)); w.u16(col); w.u16(row); w.u16(degrees)
  w.u32(pieces.length); w.u32(total); w.u32(0)
  for (const p of pieces) { w.u8(p.cls); w.varint(p.id); w.varint(p.points.length / 2) }
  for (let axis = 0; axis < 2; axis++) {
    let prev = axis === 0 ? -180_000_000 + col * size : 90_000_000 - row * size
    for (const p of pieces) for (let i = axis; i < p.points.length; i += 2) { w.varint(zigzag(p.points[i] - prev)); prev = p.points[i] }
  }
  return w.bytes()
}
