// Deterministic two-renderer fixture: the site's real WebGL 2 globe (src/earth.ts) and the Canvas 2D fallback
// (src/canvasEarth.ts) draw the same ETOPO view, the same library event list and the same stepped field.
// Exposes window.fx; tools/verify-force-physics.mjs drives it. Nothing here draws on the planet.
import {createPlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'
import {readSolarWaterMask} from '@dajiaohuang/orbcraft/solar/surface'
import {waterLevels} from '../../src/waterLevels'
import {createWaterPlaneCache, FORCE_SURFACE} from '../../src/waterPlane'
import type {WaterMask} from '../../src/coverage'
import {createEarth, type Earth, type EarthView} from '../../src/earth'
import {createCanvasEarth, type CanvasEarth} from '../../src/canvasEarth'
import {disturbances, type ForceGestureEvent} from '../../src/disturbances'
import {loadOverview} from '../../src/elevation'
import {projectionFor} from '../../src/navigation'
import {fitZoom} from '../../src/viewState'

const W = 800, H = 600
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
type Px = Uint8ClampedArray | Uint8Array

let gl: WebGL2RenderingContext | null = null
let earthG: Earth | undefined, earthC: CanvasEarth | undefined
let canvasG: HTMLCanvasElement, canvasC: HTMLCanvasElement
let overview: Int16Array
const d = disturbances()
const warnings: string[] = []
// The site's own corrected water mask (src/surfaceWater.ts, 2048 preview level): the shore check runs with and without it.
let mask: WaterMask | undefined
// Negative controls only: hand the renderer a reversed or empty shoreline while the expectation keeps the true one.
let sabotage: '' | 'flip' | 'off' = ''
const LIN = Array.from({length: 256}, (_, i) => { const c = i / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4 })
const warn = console.warn
console.warn = (...a: unknown[]) => { warnings.push(a.map(String).join(' ').slice(0, 300)); warn(...a) }

function baseView(lon: number, lat: number, extra: Partial<EarthView> = {}): EarthView {
  const v: EarthView = {width: W, height: H, longitude: lon, latitude: lat, zoom: 0, projection: 'orthographic', time: 0,
    sun: [lon, Math.max(-20, Math.min(20, lat))], clouds: 0, atmosphere: false, mode: 'natural', seaLevel: 0, grid: false, lighting: true, ...extra}
  if (!extra.zoom) v.zoom = fitZoom(v) + (extra.zoom ?? 0)
  return v
}

async function init(mode: typeof sabotage = '') {
  sabotage = mode
  canvasG = document.createElement('canvas'); canvasG.width = W; canvasG.height = H
  canvasC = document.createElement('canvas'); canvasC.width = W; canvasC.height = H
  document.body.append(canvasG, canvasC)
  earthG = createEarth(canvasG, () => {})
  if (earthG) gl = canvasG.getContext('webgl2')
  // This fixture reads back every frame. Pick the CPU backing store up front:
  // switching mid-run changes antialiasing of the Equal Earth clip even on the
  // same unforced frame. The actual app below keeps its normal browser policy.
  canvasC.getContext('2d', {alpha: true, willReadFrequently: true})
  earthC = createCanvasEarth(canvasC, () => {})
  overview = await loadOverview(new AbortController().signal)
  d.base(overview)
  try {
    const level = waterLevels.find(l => l.width === 2048)!
    mask = await readSolarWaterMask(level as never, {baseUrl: 'assets/surface', timeoutMs: 30000, polarWaterCorrection: true}) as never
  } catch (e) { warnings.push('water mask ' + String(e)) }
  // Wait for day/night/cloud imagery in both renderers.
  const v = baseView(90, 20, {clouds: 1})
  const t0 = performance.now()
  while (performance.now() - t0 < 30000) {
    earthG?.render(v, d.field, overview); earthC?.render(v, d.field, overview)
    const g = earthG?.stats(), c = earthC?.stats()
    if ((!g || (g.loaded >= 3 && g.pending === 0)) && (!c || (c.loaded >= 2 && c.pending === 0))) break
    await sleep(150)
  }
  let renderer = 'none'
  if (gl) { const e = gl.getExtension('WEBGL_debug_renderer_info'); renderer = e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'webgl2' }
  const bank = await bankProbe()
  const thermal = await thermalProbe()
  return {bank, thermal, mask: mask ? [mask.width, mask.height] : null, webgl: !!earthG, canvas: !!earthC, renderer, g: earthG?.stats(), c: earthC?.stats(), field: {w: d.field.width, h: d.field.height, shoreline: !!d.field.shoreline}}
}

/** Pixels top-down RGBA for one renderer. */
async function grab(which: 'G' | 'C', v: EarthView, field = d.field, terrain = overview, water?: WaterMask): Promise<Px> {
  if (which === 'G') {
    earthG!.render(v, field, terrain, undefined, water)
    const px = new Uint8Array(W * H * 4)
    gl!.readPixels(0, 0, W, H, gl!.RGBA, gl!.UNSIGNED_BYTE, px)
    const out = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) out.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4)
    return out
  }
  earthC!.render(v, field, terrain, undefined, water)
  // Live raster first, refined after REFINE_MS; draw again so both renderers are compared at full quality.
  for (let i = 0; i < 6 && earthC!.raster().quality !== 'full'; i++) { await sleep(190); earthC!.render(v, field, terrain, undefined, water) }
  if (earthC!.raster().quality !== 'full') throw new Error('Canvas did not reach full resolution')
  return canvasC.getContext('2d')!.getImageData(0, 0, W, H).data
}
const backends = () => [earthG ? 'G' : '', earthC ? 'C' : ''].filter(Boolean) as ('G' | 'C')[]

function centre(pixels: Px) {
  const offset = (H / 2 * W + W / 2) * 4
  return Array.from(pixels.subarray(offset, offset + 3))
}

/** A small, signed temperature anomaly on bare ground, at two material scales. */
async function thermalProbe() {
  const result: Record<string, Record<string, number[]>> = {}
  const v = baseView(10, 20, {mode:'thermal', lighting:false})
  const width = 64, height = 32, n = width * height
  const terrain = new Int16Array(overview.length).fill(10)
  const dry = createPlanetForces({width, height, elevation:new Float32Array(n).fill(10)})
  for (const b of backends()) {
    const at = async (kelvin: number, heatScaleK = dry.heatScaleK) => {
      const heat = new Float32Array(n).fill(kelvin / heatScaleK)
      return centre(await grab(b, v, {...dry, heat, heatScaleK}, terrain))
    }
    result[b] = {base:await at(0), cool:await at(-3), warm:await at(3),
      coolHalf:await at(-3, dry.heatScaleK / 2), warmHalf:await at(3, dry.heatScaleK / 2)}
  }
  return result
}

const linMean = (pixels: Px) => centre(pixels).map(c => LIN[c])
/** Progress of `after` from `before` along the axis from reference `from` to reference `to` (linear light, 0 = none, 1 = all the way). */
function progress(before: number[], after: number[], from: number[], to: number[]) {
  let num = 0, den = 0
  for (let c = 0; c < 3; c++) { const a = to[c] - from[c]; num += (after[c] - before[c]) * a; den += a * a }
  return {progress: +(num / Math.max(den, 1e-12)).toFixed(3), contrast: +Math.sqrt(den).toFixed(4)}
}

/**
 * Known bed and known water level, unlit so every sample shares the same (absent) light. A uniform 64x32 field over
 * uniform terrain at 11, 12 and 20 m; the water stands at 12 m. Only the 11 m bank may change, and it must move toward
 * natural open water (Blue Marble ocean, unforced) and away from natural dry ground: references that are imagery, not the
 * renderer's flood palette. The reverse transition (exposed -10 m seabed) must move toward natural dry ground.
 * Two banks: Sahara (dark water against bright sand) and the Greenland ice sheet (dark water against bright ice).
 */
async function bankProbe() {
  const result: Record<string, Record<string, unknown>> = {}
  const width = 64, height = 32, n = width * height
  const groundElevationM = new Float32Array(n).fill(10)
  const dry = createPlanetForces({width, height, elevation: groundElevationM})
  const wet = {...dry, groundElevationM, water: new Float32Array(n).fill(2), wave: new Float32Array(n).fill(2),
    shoreline: {cells: new Float32Array(n).fill(1), count: n, revision: 1}}
  const sites = {sahara: {land: [10, 22], sea: [-30, 10]}, ice: {land: [-40, 72], sea: [-25, 58]}}
  const floor = new Int16Array(overview.length).fill(-10)
  const bed = new Float32Array(n).fill(-10)
  const ocean = createPlanetForces({width, height, elevation: bed})
  const exposedField = {...ocean, groundElevationM: bed, water: new Float32Array(n), wave: bed.slice(),
    shoreline: {cells: new Float32Array(n).fill(-1), count: n, revision: 1}}
  for (const b of backends()) {
    const r: Record<string, unknown> = {}
    for (const [site, {land, sea}] of Object.entries(sites)) {
      const v = baseView(land[0], land[1], {lighting: false}), vs = baseView(sea[0], sea[1], {lighting: false})
      // Natural references: unforced imagery over its own ETOPO, unlit.
      const seaRef = await grab(b, vs, dry, overview), landRef = await grab(b, v, dry, overview)
      const S = linMean(seaRef), L = linMean(landRef)
      const banks: Record<string, unknown> = {}
      for (const metres of [11, 12, 20]) {
        const terrain = new Int16Array(overview.length).fill(metres)
        const before = await grab(b, v, dry, terrain), after = await grab(b, v, sabotaged(wet), terrain)
        const bb = centre(before), aa = centre(after)
        banks[metres] = {before: bb, after: aa, ...progress(linMean(before), linMean(after), L, S),
          diagnosticBlueMinusRed: (aa[2] - aa[0]) - (bb[2] - bb[0])}
      }
      r[site] = {seaRef: centre(seaRef), landRef: centre(landRef), banks}
      if (site === 'sahara') {
        // The inverse transition: previously open sea at -10 m, water gone. Same unlit view, natural references.
        const vSea = baseView(sea[0], sea[1], {lighting: false})
        const before = await grab(b, vSea, ocean, floor), after = await grab(b, vSea, sabotaged(exposedField), floor)
        const bb = centre(before), aa = centre(after)
        r.exposure = {before: bb, after: aa, ...progress(linMean(before), linMean(after), S, L),
          diagnosticBlueMinusRed: (aa[2] - aa[0]) - (bb[2] - bb[0])}
      }
    }
    result[b] = r
  }
  return result
}

/** The field the renderer receives in a negative control; the expectation always keeps the true shoreline. */
function sabotaged<T extends {shoreline?: {cells: Float32Array, count: number, revision: number}}>(field: T): T {
  const shore = field.shoreline
  if (!sabotage || !shore) return field
  const cells = sabotage === 'flip' ? shore.cells.map(c => -c) : new Float32Array(shore.cells.length)
  return Object.create(field, {shoreline: {value: {revision: shore.revision + 7919, cells, count: sabotage === 'flip' ? shore.count : 0}}}) as T
}

function diffCount(a: Px, b: Px, thr = 3) {
  let n = 0, m = 0
  for (let i = 0; i < a.length; i += 4) {
    const e = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]))
    if (e > thr) n++; if (e > m) m = e
  }
  return {pixels: n, max: m}
}

const cellOf = (lon: number, lat: number) => {
  const f = d.field, x = Math.floor(((lon + 180) / 360 * f.width) % f.width + f.width) % f.width
  const y = Math.min(f.height - 1, Math.max(0, Math.floor((90 - lat) / 180 * f.height)))
  return [x, y]
}
/** Any simulated field (height, sea surface, heat, shaking, wet/dry change) within `ring` cells. */
function fieldNear(lon: number, lat: number, ring = 1) {
  const f = d.field, [cx, cy] = cellOf(lon, lat), shore = f.shoreline?.cells, t = d.transport
  for (let dy = -ring; dy <= ring; dy++) for (let dx = -ring; dx <= ring; dx++) {
    const y = cy + dy; if (y < 0 || y >= f.height) continue
    const i = y * f.width + ((cx + dx) % f.width + f.width) % f.width
    if (Math.abs(f.heightDelta[i]) > .5 || Math.abs(f.wave[i]) > .02 || f.heat[i] > .005 || f.shake[i] > .005 || (shore && shore[i] !== 0)
      || (t && Math.abs(t.east[i]) + Math.abs(t.north[i]) > 1e-4)) return true
  }
  return false
}
const visible = (v: EarthView, lon: number, lat: number) => {
  if (v.projection !== 'orthographic') return true
  const r = Math.PI / 180, a = Math.sin(lat * r) * Math.sin(v.latitude * r) + Math.cos(lat * r) * Math.cos(v.latitude * r) * Math.cos((lon - v.longitude) * r)
  return a > .15
}

/** Changed pixels mapped back to lon/lat: count, centroid and pixels without any field nearby. */
function changedMap(v: EarthView, a: Px, b: Px, thr = 10, ring = 2) {
  const p = projectionFor(v)
  let n = 0, unexplained = 0, white = 0, sx = 0, sy = 0, sz = 0
  const set = new Set<number>()
  const examples: number[][] = []
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const i = (y * W + x) * 4
    const e = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]))
    if (e <= thr) continue
    // A bright white patch appearing in a dark sea is a sensitive glint regression.
    if (Math.min(b[i], b[i+1], b[i+2]) > 190 && Math.max(a[i], a[i+1], a[i+2]) < 140) white++
    const ll = p.invert!([x + .5, y + .5]); if (!ll || !Number.isFinite(ll[0])) continue
    n++
    const r = Math.PI / 180
    sx += Math.cos(ll[1] * r) * Math.cos(ll[0] * r); sy += Math.cos(ll[1] * r) * Math.sin(ll[0] * r); sz += Math.sin(ll[1] * r)
    set.add(Math.floor((ll[1] + 90) * 4) * 1440 + Math.floor((ll[0] + 180) * 4))
    if (!fieldNear(ll[0], ll[1], ring)) { unexplained++; if (examples.length < 6) examples.push([x, y, +ll[0].toFixed(2), +ll[1].toFixed(2), e]) }
  }
  const lon = Math.atan2(sy, sx) * 180 / Math.PI, lat = Math.atan2(sz, Math.hypot(sx, sy)) * 180 / Math.PI
  return {n, unexplained, white, centroid: n ? [+lon.toFixed(3), +lat.toFixed(3)] : null, set, examples}
}
const iou = (a: Set<number>, b: Set<number>) => { let i = 0; for (const k of a) if (b.has(k)) i++; return +(i / Math.max(1, a.size + b.size - i)).toFixed(3) }
const gc = (a: number[] | null, b: number[] | null) => {
  if (!a || !b) return null
  const r = Math.PI / 180
  return +(Math.acos(Math.min(1, Math.sin(a[1] * r) * Math.sin(b[1] * r) + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.cos((a[0] - b[0]) * r))) / r).toFixed(3)
}

/** Static sea (1), land (-1) or partial coast (0) at a point: the water mask (≥200 / ≤55 of 255) when it is used, else the sign of the ETOPO overview. */
function staticClass(lon: number, lat: number, water?: WaterMask) {
  if (water) {
    const x = Math.min(water.width - 1, Math.floor((lon + 180) / 360 * water.width)), y = Math.min(water.height - 1, Math.max(0, Math.floor((90 - lat) / 180 * water.height)))
    const m = water.data[y * water.width + x]
    return m >= 200 ? 1 : m <= 55 ? -1 : 0
  }
  const x = Math.min(1023, Math.floor((lon + 180) / 360 * 1024)), y = Math.min(511, Math.max(0, Math.floor((90 - lat) / 180 * 512)))
  const h = overview[y * 1024 + x]
  // The datum itself: ETOPO's area-mean height is already a mixture, so no extra band.
  return h < 0 ? 1 : h > 0 ? -1 : 0
}
/** Sun half-vector against the cell normal: 1 at the mirror point. Orthographic views look from the view centre. */
function glintCos(v: EarthView, lon: number, lat: number) {
  const r = Math.PI / 180, u = (lo: number, la: number) => [Math.cos(la * r) * Math.cos(lo * r), Math.cos(la * r) * Math.sin(lo * r), Math.sin(la * r)]
  const N = u(lon, lat), L = u(v.sun[0], v.sun[1]), V = v.projection === 'orthographic' ? u(v.longitude, v.latitude) : N
  const H = [L[0] + V[0], L[1] + V[1], L[2] + V[2]], l = Math.hypot(...H) || 1
  return {nh: (N[0] * H[0] + N[1] * H[1] + N[2] * H[2]) / l, mu: N[0] * L[0] + N[1] * L[1] + N[2] * L[2]}
}

const FOAM_LIN = (FORCE_SURFACE.foam as readonly number[]).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
const cross = (a: readonly number[], b: readonly number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/**
 * Formal wet/dry check: same place, same light, ablation of the shoreline flag only.
 *   B = the forced field with the shoreline zeroed (waves, foam, heat and height kept), A = the forced field.
 *   The axis is local and natural: mean unforced colour of static land cells (L) to static sea cells (S) within three
 *   cells, from the unforced frame of the same view (same sun, same imagery, same projection), in linear light.
 *   progress = dot(A - B, S - L) / |S - L|^2, signed by the solver: flooding must move toward the neighbouring sea,
 *   exposure toward the neighbouring land. No palette or blue/red assumption.
 * A change must also exceed 0.005 linear along the axis (about one to three 8-bit levels), else it is flat.
 * Breaking foam within two cells (foam × water fraction legitimately whitens a newly wet pixel and darkens a newly dry
 * one) and the sun's mirror point (a new water surface may glint) are confounders. Both mix the colour toward a bright
 * near-neutral F (foam albedo) where it gets wetter and away from it where it gets drier, so along the axis they push
 * only with sign(dot(F - B, S - L)) once the progress is signed by the solver:
 *  - against the expected change: a positive result still counts; anything else is not adjudicable.
 *  - with it: a negative result cannot come from them and counts as wrong. A positive one is decided by the
 *    foam-invariant component (agree or wrong by its sign): the change and the axis projected on n = F × B (F the linear
 *    foam albedo, B the shore-free colour) - any mix toward F or rescaling of B by shading lies in span{F, B} and drops
 *    out (sin∠(F,B) ≥ 0.2, |axis·n| ≥ 0.004, |Δ·n| ≥ 0.003). Otherwise not adjudicable.
 * Also not adjudicable: fewer than three land or sea reference cells, a land/sea contrast below 0.004 linear, or a 3x3
 * footprint with any pixel whose static class (mask or ETOPO) is not plainly the pre-change state (sea or a partial
 * coastline value in a flooded footprint, land or partial in an exposed one): the renderer tints the whole pixel's albedo toward its silty flood colour, so there
 * the change shows turbid against clear water, not a change of state.
 */
function shoreControl(v: EarthView, ref: Px, a: Px, b: Px, foam: Float32Array, water?: WaterMask) {
  const f = d.field, shore = f.shoreline!, p = projectionFor(v)
  const res = {flooded: 0, exposed: 0, mixed: 0, checked: 0, agree: 0, wrong: 0, flat: 0, foam: 0, glint: 0, noRef: 0, lowContrast: 0, alreadyStatic: 0, confoundedAgree: 0, invariantAgree: 0, invariantWrong: 0,
    confoundedProgress: [] as number[], signs: new Int8Array(f.width * f.height), naExamples: [] as unknown[], wrongExamples: [] as unknown[], agreeExamples: [] as unknown[]}
  const fp = (img: Px, px: number, py: number) => {
    const o = [0, 0, 0]
    for (let yy = -1; yy <= 1; yy++) for (let xx = -1; xx <= 1; xx++) { const j = ((py + yy) * W + px + xx) * 4; for (let c = 0; c < 3; c++) o[c] += LIN[img[j + c]] }
    return o.map(c => c / 9)
  }
  const at = (lon: number, lat: number) => { const q = p([lon, lat]); if (!q) return null; const px = Math.round(q[0]), py = Math.round(q[1]); return px < 2 || py < 2 || px >= W - 2 || py >= H - 2 ? null : [px, py] }
  const wrap = (x: number) => (x % f.width + f.width) % f.width
  for (let i = 0; i < shore.cells.length; i++) {
    const s = shore.cells[i]; if (!s) continue
    if (s > 0) res.flooded++; else res.exposed++
    const x = i % f.width, y = Math.floor(i / f.width)
    const lon = -180 + (x + .5) * 360 / f.width, lat = 90 - (y + .5) * 180 / f.height
    if (!visible(v, lon, lat)) continue
    let mixed = false, foamy = false
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const yy = y + dy; if (yy < 0 || yy >= f.height) continue
      const j = yy * f.width + wrap(x + dx)
      if (foam[j] > .02) foamy = true
      if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && (Math.abs(f.heightDelta[j]) > 5 || f.heat[j] > .005 || f.shake[j] > .005)) mixed = true
    }
    if (mixed) { res.mixed++; continue }
    const pos = at(lon, lat); if (!pos) continue
    res.checked++
    const S = [0, 0, 0], L = [0, 0, 0]; let nS = 0, nL = 0
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 1) continue
      const yy = y + dy; if (yy < 0 || yy >= f.height) continue
      const jj = yy * f.width + wrap(x + dx)
      if (shore.cells[jj]) continue
      const lo = -180 + (wrap(x + dx) + .5) * 360 / f.width, la = 90 - (yy + .5) * 180 / f.height
      if (!visible(v, lo, la)) continue
      const cls = staticClass(lo, la, water); if (!cls) continue
      const q = at(lo, la); if (!q) continue
      const c = fp(ref, q[0], q[1])
      if (cls > 0) { nS++; for (let k = 0; k < 3; k++) S[k] += c[k] } else { nL++; for (let k = 0; k < 3; k++) L[k] += c[k] }
    }
    if (nS < 3 || nL < 3) { res.noRef++; continue }
    for (let k = 0; k < 3; k++) { S[k] /= nS; L[k] /= nL }
    const before = fp(b, pos[0], pos[1]), after = fp(a, pos[0], pos[1])
    const {progress: pr, contrast} = progress(before, after, L, S)
    if (contrast < .004) { res.lowContrast++; continue }
    // Judge only a footprint that is wholly in the pre-change state: any static water in a flooded footprint (or land in
    // an exposed one) gets re-tinted by the flood palette or keeps its land colour, which is a palette question.
    let inState = false
    for (let yy = -1; yy <= 1 && !inState; yy++) for (let xx = -1; xx <= 1; xx++) {
      const ll = p.invert!([pos[0] + xx + .5, pos[1] + yy + .5])
      if (ll && Number.isFinite(ll[0]) && staticClass(ll[0], ll[1], water) !== -Math.sign(s)) { inState = true; break }
    }
    if (inState) { res.alreadyStatic++; continue }
    const signed = pr * Math.sign(s)
    const g = glintCos(v, lon, lat)
    const sign = Math.abs(signed) < .02 || Math.abs(pr) * contrast < .005 ? 0 : Math.sign(signed)
    const srgb = (c: number[]) => c.map(x => Math.round(255 * (x <= .0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - .055)))
    const ex = {lon: +lon.toFixed(2), lat: +lat.toFixed(2), expected: s, progress: +signed.toFixed(3), contrast, nS, nL, px: pos[0], py: pos[1],
      shoreFree: srgb(before), shown: srgb(after), sea: srgb(S), land: srgb(L), glintCos: +g.nh.toFixed(3), foam: foamy, ownClass: staticClass(lon, lat, water)} as Record<string, unknown>
    if (foamy || (v.lighting !== false && g.mu > 0 && g.nh > .985)) {
      res.confoundedProgress.push(+signed.toFixed(3))
      // Signed by s, foam moves the progress by dot(F - B, S - L) for floods and exposures alike (more or less foam).
      const opposes = dot(FOAM_LIN.map((c, k) => c - before[k]), [S[0] - L[0], S[1] - L[1], S[2] - L[2]]) < 0
      if (opposes && sign > 0) { res.confoundedAgree++; res.signs[i] = Math.sign(s); continue }
      if (!opposes && sign < 0) { res.invariantWrong++; res.signs[i] = -Math.sign(s); if (res.wrongExamples.length < 5) res.wrongExamples.push(ex); continue }
      const n = cross(FOAM_LIN, before), nl = Math.hypot(...n), bl = Math.hypot(...before) * Math.hypot(...FOAM_LIN)
      const ax = [S[0] - L[0], S[1] - L[1], S[2] - L[2]], dd = [after[0] - before[0], after[1] - before[1], after[2] - before[2]]
      // Near-foam-coloured ground (ice, snow, bright sand) leaves only a hue rotation of a near-neutral colour along n.
      const conditioned = nl > .2 * bl
      const an = conditioned ? dot(ax, n) / nl : 0, dn = conditioned ? dot(dd, n) / nl : 0
      ex.invariant = {axis: +an.toFixed(4), change: +dn.toFixed(4)}
      if (!opposes && sign > 0 && Math.abs(an) >= .004 && Math.abs(dn) >= .003) {
        if (Math.sign(dn) === Math.sign(an) * Math.sign(s)) { res.invariantAgree++; res.signs[i] = Math.sign(s); if (res.agreeExamples.length < 3) res.agreeExamples.push(ex) }
        else { res.invariantWrong++; res.signs[i] = -Math.sign(s); if (res.wrongExamples.length < 5) res.wrongExamples.push(ex) }
        continue
      }
      if (foamy) res.foam++; else res.glint++
      if (res.naExamples.length < 4) res.naExamples.push(ex)
      continue
    }
    res.signs[i] = sign * Math.sign(s)
    if (sign === 0) res.flat++
    else if (sign > 0) { res.agree++; if (res.agreeExamples.length < 3) res.agreeExamples.push(ex) }
    else { res.wrong++; if (res.wrongExamples.length < 5) res.wrongExamples.push(ex) }
  }
  return res
}

/** Diagnostic only: sign of change in (blue - red) over the cell's on-screen footprint. Not a pass/fail criterion. */
function shoreAgreement(v: EarthView, a: Px, b: Px) {
  const f = d.field, shore = f.shoreline!, p = projectionFor(v)
  const res = {mixed: 0, flooded: 0, exposed: 0, checked: 0, agree: 0, wrong: 0, flat: 0, signs: new Int8Array(f.width * f.height), wrongExamples: [] as unknown[]}
  for (let i = 0; i < shore.cells.length; i++) {
    const s = shore.cells[i]; if (!s) continue
    if (s > 0) res.flooded++; else res.exposed++
    const x = i % f.width, y = Math.floor(i / f.width)
    const lon = -180 + (x + .5) * 360 / f.width, lat = 90 - (y + .5) * 180 / f.height
    if (!visible(v, lon, lat)) continue
    // Only cells whose look depends on wetness alone: no height change, heat or shaking within one cell.
    let mixed = false
    for (let dy = -1; dy <= 1 && !mixed; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy; if (yy < 0 || yy >= f.height) continue
      const j = yy * f.width + ((x + dx) % f.width + f.width) % f.width
      if (Math.abs(f.heightDelta[j]) > 5 || f.heat[j] > .005 || f.shake[j] > .005) { mixed = true; break }
    }
    if (mixed) { res.mixed++; continue }
    const q = p([lon, lat]); if (!q) continue
    const px = Math.round(q[0]), py = Math.round(q[1])
    if (px < 2 || py < 2 || px >= W - 2 || py >= H - 2) continue
    let dbr = 0, k = 0
    const rgb0 = [0, 0, 0], rgb1 = [0, 0, 0]
    for (let yy = -1; yy <= 1; yy++) for (let xx = -1; xx <= 1; xx++) {
      const j = ((py + yy) * W + px + xx) * 4
      for (let c = 0; c < 3; c++) { rgb0[c] += a[j + c]; rgb1[c] += b[j + c] }
      dbr += (b[j + 2] - b[j]) - (a[j + 2] - a[j]); k++
    }
    dbr /= k
    res.checked++
    const sign = Math.abs(dbr) < 2 ? 0 : Math.sign(dbr)
    res.signs[i] = sign
    if (sign === 0) res.flat++
    else if (sign === Math.sign(s)) res.agree++
    else { res.wrong++; if (res.wrongExamples.length < 5) res.wrongExamples.push({lon: +lon.toFixed(2), lat: +lat.toFixed(2), expected: s, dBlueMinusRed: +dbr.toFixed(1), px, py,
      before: rgb0.map(c => Math.round(c/k)), after: rgb1.map(c => Math.round(c/k))}) }
  }
  return res
}

function shoreCentroid() {
  const f = d.field, cells = f.shoreline?.cells
  if (!cells) return null
  let sx = 0, sy = 0, sz = 0, n = 0
  const r = Math.PI / 180
  for (let i = 0; i < cells.length; i++) if (cells[i]) {
    const lon = -180 + ((i % f.width) + .5) * 360 / f.width, lat = 90 - (Math.floor(i / f.width) + .5) * 180 / f.height
    sx += Math.cos(lat * r) * Math.cos(lon * r); sy += Math.cos(lat * r) * Math.sin(lon * r); sz += Math.sin(lat * r); n++
  }
  return n ? [+(Math.atan2(sy, sx) / r).toFixed(3), +(Math.atan2(sz, Math.hypot(sx, sy)) / r).toFixed(3)] : null
}

function dataURL(px: Px) {
  const c = document.createElement('canvas'); c.width = W; c.height = H
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(px), W, H), 0, 0)
  return c.toDataURL('image/png')
}

interface Scenario { view?: Partial<EarthView>, name: string, lon: number, lat: number, events: ForceGestureEvent[], steps: number, clouds?: number, zooms?: number[] }

async function scenario(s: Scenario) {
  const images: Record<string, string> = {}
  const out: Record<string, unknown> = {name: s.name}
  d.clear()
  const v = baseView(s.lon, s.lat, {clouds: s.clouds ?? 0, atmosphere: false, ...s.view})
  const vz = (dz: number, projection: EarthView['projection'] = 'orthographic') => {
    const w = {...v, projection, sun: v.sun}
    w.zoom = fitZoom(w) + dz
    return w
  }
  const zooms = s.zooms ?? [0, 1.5, 3]
  const views: [string, EarthView][] = [...zooms.map(z => ['ortho+' + z, vz(z)] as [string, EarthView]),
    ['equal-earth', vz(0, 'equal-earth')], ['mercator', vz(.6, 'mercator')]]
  const before: Record<string, Px> = {}
  // Warm-up: every program linked and every detail tile the view asks for loaded, until two frames agree.
  out.warmup = {}
  for (const b of backends()) for (const [k, w] of views) {
    if (b === 'G') earthG!.finishPrograms?.(w.projection)
    let prev = await grab(b, w), tries = 0
    for (; tries < 60; tries++) {
      await sleep(b === 'G' ? 120 : 10)
      const next = await grab(b, w)
      const pending = b === 'G' ? earthG!.stats().pending : earthC!.stats().pending
      if (pending === 0 && diffCount(prev, next, 0).pixels === 0) break
      prev = next
    }
    ;(out.warmup as Record<string, number>)[b + k] = tries
    before[b + k] = prev
    if (mask && k === 'ortho+' + zooms[1]) {
      let m = await grab(b, w, d.field, overview, mask)
      for (let t = 0; t < 10; t++) { await sleep(b === 'G' ? 120 : 10); const next = await grab(b, w, d.field, overview, mask); if (diffCount(m, next, 0).pixels === 0) break; m = next }
      before[b + k + '+mask'] = m
    }
  }
  for (const b of backends()) images[b + '-base'] = dataURL(before[b + 'ortho+' + zooms[1]])
  d.begin(); for (const e of s.events) if (!d.add(e)) out.refused = (out.refused as number ?? 0) + 1
  for (let i = 0; i < s.steps; i++) d.step(1 / 30)
  out.active = d.active
  out.shore = d.field.shoreline ? {count: d.field.shoreline.count, centroid: shoreCentroid()} : null
  out.transportRevision = d.transport?.revision
  let maxHeat = 0; for (const h of d.field.heat) if (h > maxHeat) maxHeat = h
  out.maxHeat = +maxHeat.toFixed(3)
  const per: Record<string, Record<string, unknown>> = {}
  const maps: Record<string, Set<number>> = {}
  // Keep all fields, including the waves and their foam, fixed. A colour delta against
  // the unforced map alone conflates a flooded pixel with a whitecap on an existing sea.
  const shore = d.field.shoreline
  const unchanged = shore?.count ? Object.create(d.field, {shoreline: {value: {
    revision: shore.revision, cells: new Float32Array(shore.cells.length), count: 0,
  }}}) as typeof d.field : undefined
  // Breaking-foam coverage per force cell, packed by the site's own module (same as both renderers).
  const plane = createWaterPlaneCache().update(d.field).plane.data
  const foam = new Float32Array(d.field.width * d.field.height)
  for (let i = 0; i < foam.length; i++) foam[i] = plane[i * 4 + 1]
  const forced = sabotaged(d.field)
  out.sabotage = sabotage || undefined
  const shoreSummary = (r: ReturnType<typeof shoreControl>) => ({flooded: r.flooded, exposed: r.exposed, mixed: r.mixed, checked: r.checked,
    agree: r.agree + r.confoundedAgree + r.invariantAgree, wrong: r.wrong + r.invariantWrong,
    underFoamOrGlint: {opposedAgree: r.confoundedAgree, aidedInvariantAgree: r.invariantAgree, aidedWrong: r.invariantWrong}, flat: r.flat, notAdjudicable: {foam: r.foam, glint: r.glint, noReference: r.noRef, lowContrast: r.lowContrast, alreadyInState: r.alreadyStatic},
    confoundedProgress: r.confoundedProgress.slice(0, 12), wrongExamples: r.wrongExamples, agreeExamples: r.agreeExamples, notAdjudicableExamples: r.naExamples})
  for (const [k, w] of views) {
    per[k] = {}
    for (const b of backends()) {
      const after = await grab(b, w)
      if (k === 'ortho+' + zooms[1]) images[b + '-after'] = dataURL(after)
      const m = changedMap(w, before[b + k], after)
      maps[b + k] = m.set
      const entry: Record<string, unknown> = {changed: m.n, white: m.white, unexplained: m.unexplained, centroid: m.centroid, examples: m.examples}
      if (unchanged) {
        const background = await grab(b, w, unchanged)
        const shown = forced === d.field ? after : await grab(b, w, forced)
        const ctl = shoreControl(w, before[b + k], shown, background, foam)
        entry.shore = shoreSummary(ctl)
        entry.shoreDelta = diffCount(background, shown, 0)
        ;(entry as {signs?: Int8Array}).signs = ctl.signs
        // Diagnostics kept from the earlier indicator: sign of Δ(B−R), against the shore-free and the unforced frame.
        const sh = shoreAgreement(w, background, shown), full = shoreAgreement(w, before[b + k], shown)
        entry.diagnosticBlueMinusRed = {agree: sh.agree, wrong: sh.wrong, flat: sh.flat, againstUnforced: {agree: full.agree, flat: full.flat, oppositeColour: full.wrong}, wrongExamples: sh.wrongExamples.slice(0, 2)}
        if (mask && before[b + k + '+mask']) {
          const bg = await grab(b, w, unchanged, overview, mask), am = await grab(b, w, forced, overview, mask)
          const cm = shoreControl(w, before[b + k + '+mask'], am, bg, foam, mask)
          entry.shoreWithMask = shoreSummary(cm)
          const dm = shoreAgreement(w, bg, am)
          entry.diagnosticBlueMinusRedWithMask = {agree: dm.agree, wrong: dm.wrong, flat: dm.flat}
        }
      }
      // Stillness: the same field at a later animation time draws the same picture.
      if (k === 'ortho+' + zooms[1]) {
        const later = await grab(b, {...w, time: w.time + 123.4})
        entry.stillDiff = diffCount(after, later, 0)
      }
      per[k][b] = entry
    }
    if (per[k].G && per[k].C) {
      const g = per[k].G as Record<string, unknown>, c = per[k].C as Record<string, unknown>
      per[k].cross = {iou: iou(maps['G' + k], maps['C' + k]), centroidDeg: gc(g.centroid as number[], c.centroid as number[])}
      const gs = (g as {signs?: Int8Array}).signs, cs = (c as {signs?: Int8Array}).signs
      if (gs && cs) {
        let both = 0, same = 0, opposite = 0
        for (let i = 0; i < gs.length; i++) if (gs[i] && cs[i]) { both++; if (gs[i] === cs[i]) same++; else opposite++ }
        ;(per[k].cross as Record<string, unknown>).shoreSign = {both, same, opposite}
      }
    }
    for (const b of ['G', 'C']) if (per[k][b]) delete (per[k][b] as {signs?: unknown}).signs
    // Projection alignment: changed area centroid against the simulated cells' centroid.
    for (const b of backends()) {
      const e = per[k][b] as Record<string, unknown>
      e.offsetFromShoreDeg = gc(e.centroid as number[], (out.shore as {centroid: number[]} | null)?.centroid ?? null)
    }
  }
  out.views = per
  // Undo and reset return the field and the picture to the start.
  d.undo()
  out.undo = {}
  for (const b of backends()) (out.undo as Record<string, unknown>)[b] = diffCount(before[b + 'ortho+' + zooms[1]], await grab(b, views[1][1]), 0)
  d.begin(); for (const e of s.events) d.add(e)
  for (let i = 0; i < s.steps; i++) d.step(1 / 30)
  d.clear()
  out.reset = {}
  for (const b of backends()) (out.reset as Record<string, unknown>)[b] = diffCount(before[b + 'ortho+' + zooms[1]], await grab(b, views[1][1]), 0)
  out.activeAfterReset = d.active
  return {out, images}
}

/** Mean render cost per backend while the field moves (each frame steps the field) and when nothing changed. */
async function frameCost(lon: number, lat: number, frames = 30) {
  d.clear()
  const v = baseView(lon, lat, {clouds: .52, atmosphere: true})
  d.begin(); d.add({kind: 'tsunami', lon, lat, radiusDeg: 6, strength: 1, bearingDeg: 0}); d.add({kind: 'storm', lon: lon + 6, lat, radiusDeg: 8, strength: 1, spin: 1})
  const res: Record<string, unknown> = {}
  for (const b of backends()) {
    const times: number[] = [], still: number[] = [], step: number[] = []
    for (let i = 0; i < frames; i++) {
      const s0 = performance.now(); d.step(1 / 60); step.push(performance.now() - s0)
      const t0 = performance.now()
      if (b === 'G') { earthG!.render(v, d.field, overview); gl!.readPixels(0, 0, 1, 1, gl!.RGBA, gl!.UNSIGNED_BYTE, new Uint8Array(4)) }
      else earthC!.render(v, d.field, overview)
      times.push(performance.now() - t0)
    }
    for (let i = 0; i < frames; i++) {
      const t0 = performance.now()
      if (b === 'G') { earthG!.render(v, d.field, overview); gl!.readPixels(0, 0, 1, 1, gl!.RGBA, gl!.UNSIGNED_BYTE, new Uint8Array(4)) }
      else earthC!.render(v, d.field, overview)
      still.push(performance.now() - t0)
    }
    const med = (a: number[]) => +[...a].sort((x, y) => x - y)[a.length >> 1].toFixed(2)
    const p90 = (a: number[]) => +[...a].sort((x, y) => x - y)[Math.floor(a.length * .9)].toFixed(2)
    res[b] = {movingMedianMs: med(times), movingP90Ms: p90(times), stillMedianMs: med(still), stepMedianMs: med(step),
      raster: b === 'C' ? earthC!.raster() : undefined}
  }
  d.clear()
  return res
}

;(window as unknown as {fx: unknown}).fx = {init, scenario, frameCost, setSabotage: (m: typeof sabotage) => { sabotage = m }, warnings: () => warnings, glError: () => gl?.getError()}
;(window as unknown as {fxReady: boolean}).fxReady = true
