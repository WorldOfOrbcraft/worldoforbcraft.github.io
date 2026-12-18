// The sea surface of the force field for both Earth renderers (docs/physical-forces.md). Orbcraft's packWaterPlane
// resolves, per force cell, breaking coverage from the inward velocity jump and depth, and the orientation of the
// free surface from differences between wet cells only, so a coastline is never read as a water slope. The site keeps
// the sea-surface height beside them, in the layout its single wave texture unit holds:
//   R: absolute free-surface level (m), G: breaking-foam coverage 0..1, B: east slope × WATER_SLOPE_SCALE, A: north slope × WATER_SLOPE_SCALE.
// The WebGL renderer uploads it as one RGBA16F texture (unit `Wave`), the Canvas renderer samples it on the CPU; both
// reconstruct it with the same bounded cubic B-spline and turn the slope into a normal with the same bounded tilt.
// Nothing here reads the clock or writes to the forces; one buffer per field identity, repacked only when the wave
// revision moves.
import {packWaterPlane, WATER_SLOPE_SCALE} from '@dajiaohuang/orbcraft/gpu'
import type {PlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'

export {floodCover, WATER_SLOPE_SCALE, waterTilt, sampleCubicGrid, cubicGridGLSL, waterPlaneGLSL, FORCE_SURFACE} from '@dajiaohuang/orbcraft/gpu'

/** Channels of a packed texel. */
export const WATER_PLANE_CHANNELS = 4

export interface WaterPlane {
  /** RGBA per force cell: absolute wet surface (m), foam, east and north slope in thousandths. Row 0 is the northern edge, column 0 at -180°. */
  readonly data: Float32Array
  readonly width: number
  readonly height: number
  /** Wave revision last packed, -1 before the first pack. */
  revision: number
  /** Peak foam coverage of the last pack. */
  foam: number
  /** Number of packs, for diagnostics and tests. */
  packs: number
}

type WaterForces = Parameters<typeof packWaterPlane>[3] & Pick<PlanetForces, 'revision'>

interface Holder { plane?: WaterPlane, source?: WaterForces, columns?: Int32Array, rows?: Int32Array }
interface Update { plane: WaterPlane, changed: boolean }

/**
 * A cache that keeps one plane for the field it was last given. `update` returns the plane and whether it was
 * repacked; a field whose wave revision did not move costs one comparison.
 */
export function createWaterPlaneCache() {
  let h: Holder = {}
  // One result object, reused: a frame allocates nothing here.
  let result = {changed: false} as Update
  function update(forces: WaterForces): Update {
    const {width: w, height: hh} = forces
    if (h.source !== forces || !h.plane || h.plane.width !== w || h.plane.height !== hh) {
      h.source = forces
      if (!h.plane || h.plane.width !== w || h.plane.height !== hh) {
        const columns = new Int32Array(w), rows = new Int32Array(hh)
        for (let x = 0; x < w; x++) columns[x] = x
        for (let y = 0; y < hh; y++) rows[y] = y
        h.columns = columns; h.rows = rows
        h.plane = {data: new Float32Array(w * hh * WATER_PLANE_CHANNELS), width: w, height: hh, revision: -1, foam: 0, packs: 0}
      } else h.plane.revision = -1
    }
    const plane = result.plane = h.plane
    result.changed = plane.revision !== forces.revision.wave
    if (result.changed) {
      plane.foam = packWaterPlane(plane.data, h.columns!, h.rows!, forces, 'level')
      plane.packs++
      plane.revision = forces.revision.wave
    }
    return result
  }
  function clear() {h = {}; result = {changed: false} as Update}
  return {update, clear, get plane() { return h.plane }}
}

/** Steepest packed free-surface slope (rise over run), for diagnostics and tests; scans the plane. */
export function peakWaterSlope(plane: WaterPlane) {
  const d = plane.data
  let s2 = 0
  for (let o = 0; o < d.length; o += 4) { const q = d[o + 2] * d[o + 2] + d[o + 3] * d[o + 3]; if (q > s2) s2 = q }
  return Math.sqrt(s2) / WATER_SLOPE_SCALE
}
