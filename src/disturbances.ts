import {earthForceWaters} from '@dajiaohuang/orbcraft/solar/surface'
import {createAdvectedForces, createForceHistory, reduceForceBed, surfaceTransportOf, WET_DEPTH_M, type ForceGestureEvent,
  type ForceFrame, type PlanetForces, type SurfaceTransport} from '@dajiaohuang/orbcraft/simulation/forces'

export type {ForceGestureEvent, SurfaceTransport} from '@dajiaohuang/orbcraft/simulation/forces'

export const OVERVIEW_WIDTH = 1024, OVERVIEW_HEIGHT = 512
const FACTOR = 2, WIDTH = OVERVIEW_WIDTH / FACTOR, HEIGHT = OVERVIEW_HEIGHT / FACTOR

/** Forces whose wind also carries the cloud image (the air's back-traced displacement, docs/physical-forces.md). */
function createField(elevation?: Float32Array): PlanetForces {
  // A centimetre at the coast is the display wetting threshold. Smaller remaining
  // motion is retained in the solver for the next gesture.
  return createAdvectedForces({material:'ocean', width:elevation ? WIDTH : 384, height:elevation ? HEIGHT : 192,
    elevation, ...(elevation && earthForceWaters(elevation)), tuning:{displayWaveM: WET_DEPTH_M}})
}

/** The air's back-trace for the cloud layer, or undefined for a field without one (a plain `createPlanetForces`). */
export function transportOf(forces: ForceFrame | undefined): SurfaceTransport | undefined {
  return surfaceTransportOf(forces)
}

/** One equal-weight block average of the ETOPO overview per simulation cell; voids are left out of the mean. */
export function forceBed(heights: Int16Array): Float32Array {
  if (heights.length !== OVERVIEW_WIDTH * OVERVIEW_HEIGHT) throw new RangeError('Expected the Earth overview')
  return reduceForceBed(heights, OVERVIEW_WIDTH, OVERVIEW_HEIGHT, FACTOR)
}

/** Orbcraft `createForceHistory` options (docs/disturbance-history.md); the field factory is this module's. */
export interface DisturbanceOptions {
  /** Step log capacity, steps. */
  capacity?: number
  /** Stroke-start snapshots kept for instant undo; each holds the full field (about 26 MB on the measured bed). */
  checkpoints?: number
  /** Replay budget per animation frame, ms: spreads work only, never changes a result. */
  frameMs?: number
  /** A replay estimated at most this long finishes inside `base` or `undo`; a longer one runs over the frames, ms. */
  syncMs?: number
  /** Optional deterministic limits in recorded steps; past them `undo` is refused and a new bed waits. */
  maxUndoReplaySteps?: number
  maxRebaseReplaySteps?: number
  now?: () => number
}

/**
 * Editable gestures are small ordered sets of library events applied to the field at once. Nothing is drawn on top
 * of the planet: terrain, sea surface, heat and air show only through the renderer's reading of the fields.
 * The ETOPO bed arriving late and undo keep every remaining gesture at its own moment: Orbcraft's force history
 * re-integrates the recorded steps on a fresh field a little per frame or restores a stroke-start snapshot, with the
 * same result on a busy or an idle machine.
 */
export function earthHistory(initialBed?: Float32Array, options: DisturbanceOptions = {}) {
  return createForceHistory<ForceGestureEvent, Float32Array, PlanetForces>({...options, initialBed, create: createField, activity: field => field.changing})
}

/** Synchronous use for scientific comparisons, tests and offline captures. */
export function disturbances(options: DisturbanceOptions = {}) {
  const history = earthHistory(undefined, options)
  return {
    get field(): PlanetForces { return history.field },
    get transport(): SurfaceTransport | undefined { return transportOf(history.field) },
    /** True while the field moves or a replay is pending: the host keeps calling `step`. */
    get active() { return history.active },
    get busy() { return history.busy },
    get count() { return history.count },
    /** Log size, snapshots and replay progress. */
    history: () => history.stats(),
    base(heights: Int16Array) { history.rebase(forceBed(heights)) },
    begin() { history.begin() },
    add(event: ForceGestureEvent) { return history.add(event) },
    step(dt: number) { history.step(dt) },
    /** Replay work without advancing time, for a paused view. */
    work(ms?: number) { history.work(ms) },
    /** False when refused (log overflow or a step limit); `history()` says why. */
    undo() { return history.undo() },
    clear() { history.clear() },
    /** The old fallback, only on request: every remaining gesture applied at once on the current bed. */
    restart() { history.restart() },
  }
}
