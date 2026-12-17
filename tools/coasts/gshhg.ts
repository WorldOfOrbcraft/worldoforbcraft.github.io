// Reader for the native GSHHG binary (gshhs_[cfhil].b, big-endian; header layout from README.TXT of GSHHG 2.3.7).
import {readFileSync} from 'node:fs'

export interface GshhgPolygon {
  id: number
  level: number
  /** 0 = CIA WDBII, 1 = WVS (README: source bit of flag). */
  source: number
  river: boolean
  greenwich: number
  /** Extent in micro-degrees as stored. */
  west: number; east: number; south: number; north: number
  /** Area in 1/10 km² (scaled per README note for 2.2.0+; kept raw). */
  area: number
  container: number
  ancestor: number
  /** Interleaved lon, lat in integer micro-degrees exactly as stored. */
  points: Int32Array
}

const HEADER_INTS = 11

export function* readGshhg(path: string): Generator<GshhgPolygon> {
  const buf = readFileSync(path)
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let at = 0
  while (at < buf.byteLength) {
    if (at + HEADER_INTS * 4 > buf.byteLength) throw Error(`Truncated header at ${at}`)
    const h = (i: number) => view.getInt32(at + i * 4, false)
    const id = h(0), n = h(1), flag = h(2)
    if (n < 0 || at + HEADER_INTS * 4 + n * 8 > buf.byteLength) throw Error(`Bad point count ${n} for polygon ${id}`)
    const points = new Int32Array(n * 2)
    const base = at + HEADER_INTS * 4
    for (let i = 0; i < n * 2; i++) points[i] = view.getInt32(base + i * 4, false)
    yield {
      id, level: flag & 255, greenwich: (flag >> 16) & 3, source: (flag >> 24) & 1, river: ((flag >> 25) & 1) === 1,
      west: h(3), east: h(4), south: h(5), north: h(6), area: h(7), container: h(9), ancestor: h(10), points,
    }
    at = base + n * 8
  }
}
