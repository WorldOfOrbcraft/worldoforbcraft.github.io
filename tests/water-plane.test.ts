import {expect, test} from 'bun:test'
import {createPlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'
import {EARTH_INVERSES} from '../src/earth'
import {earthFragment} from '../src/earthShader'
import {createWaterPlaneCache, FORCE_SURFACE, peakWaterSlope, sampleCubicGrid, WATER_SLOPE_SCALE, waterTilt} from '../src/waterPlane'

const R = 6371008.8

/** A hand-built field: `wet(x, y)` cells hold `depth` metres of water and the surface `wave(x, y)` above rest. */
function field(w: number, h: number, wet: (x: number, y: number) => boolean, wave: (x: number, y: number) => number, depth = 4000) {
  const water = new Float32Array(w * h), surface = new Float32Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!wet(x, y)) continue
    const c = wave(x, y)
    surface[y * w + x] = c
    water[y * w + x] = depth + c
  }
  return {width: w, height: h, radiusM: R, wave: surface, water, revision: {terrain: 0, wave: 1, wind: 0, heat: 0, shake: 0}}
}

test('a sea at rest packs nothing: no tilt, no foam, so a calm sea keeps its observed colour', () => {
  const cache = createWaterPlaneCache()
  const {plane} = cache.update(field(64, 32, () => true, () => 0))
  expect(plane.data.every(v => v === 0)).toBe(true)
  expect(plane.foam).toBe(0)
  expect(peakWaterSlope(plane)).toBe(0)
})

test('a raised sea against a coast has no slope there: only wet neighbours are differenced', () => {
  // West half sea standing 2 m above rest, east half dry land. A difference across the coast would read 2 m per cell.
  const w = 64, h = 32
  const f = field(w, h, x => x < w / 2, () => 2)
  const {plane} = createWaterPlaneCache().update(f)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4
    expect(plane.data[o + 2]).toBe(0)
    expect(plane.data[o + 3]).toBe(0)
    if (x >= w / 2) expect(plane.data[o + 1]).toBe(0)
  }
  // 2 m over 4 km of water is far from the McCowan breaking limit: no foam anywhere, the coast included.
  expect(plane.foam).toBe(0)
})

test('on height-only input, a crest near the still depth breaks, the same crest in the deep ocean does not', () => {
  const shallow = createWaterPlaneCache().update(field(32, 16, () => true, () => 1.2, 1)).plane
  const deep = createWaterPlaneCache().update(field(32, 16, () => true, () => 1.2, 4000)).plane
  expect(shallow.foam).toBeGreaterThan(.9)
  expect(deep.foam).toBe(0)
  // G holds the foam, R keeps the sea-surface displacement the flood depth reads.
  expect(shallow.data[1]).toBeCloseTo(shallow.foam, 6)
  expect(deep.data[0]).toBeCloseTo(1.2, 6)
})

test('an uplifted water column only foams at a compressive front, and undo clears the current', () => {
  const width=256, height=128, sea = createPlanetForces({width,height,elevation:new Float32Array(width*height).fill(-4000)})
  const cache=createWaterPlaneCache()
  sea.apply({kind:'volcano',lon:0,lat:0,radiusDeg:10.7,strength:2.13})
  const restore=sea.checkpoint()
  const {plane}=cache.update(sea)
  expect(plane.foam).toBe(0)
  expect(peakWaterSlope(plane)).toBeGreaterThan(0)
  const before=plane.data.slice()
  expect(cache.update(sea).changed).toBe(false)
  for(let i=0;i<15;i++) sea.step(1/30)
  expect(cache.update(sea).plane.foam).toBe(0)
  for(let i=15;i<90;i++) sea.step(1/30)
  expect(cache.update(sea).plane.foam).toBeGreaterThan(.5)
  restore()
  expect(cache.update(sea).plane.data).toEqual(before)
  expect(plane.foam).toBe(0)
})

test('the slope is rise over run on the sphere, east and north positive, stored in WATER_SLOPE_SCALE units', () => {
  const w = 512, h = 256, gradient = 1e-5
  const run = 2 * Math.PI * R / w
  // A sea surface rising eastwards by `gradient` metres per metre on row 128 (the same height on every row of a column,
  // so nothing rises northwards); the seam is kept out of the band.
  const lat = Math.PI / 2 - 128.5 * Math.PI / h
  const f = field(w, h, (x, y) => x > 100 && x < 300 && y > 100 && y < 156, x => gradient * x * run * Math.cos(lat))
  const {plane} = createWaterPlaneCache().update(f)
  const o = (128 * w + 200) * 4
  expect(plane.data[o + 2] / WATER_SLOPE_SCALE).toBeCloseTo(gradient, 8)
  expect(Math.abs(plane.data[o + 3])).toBeLessThan(1e-9 * WATER_SLOPE_SCALE)
})

test('the cache repacks only when the wave revision moves and never writes to the field', () => {
  const f = field(64, 32, x => x < 40, (x, y) => Math.sin(x / 5) * Math.cos(y / 4))
  const copy = [f.wave.slice(), f.water.slice()]
  const cache = createWaterPlaneCache()
  const first = cache.update(f)
  expect(first.changed).toBe(true)
  const buffer = first.plane.data
  const again = cache.update(f)
  expect(again.changed).toBe(false)
  expect(again.plane.packs).toBe(1)
  expect(again).toBe(first) // one result object: a frame allocates nothing
  f.revision.wave++
  const moved = cache.update(f)
  expect(moved.changed).toBe(true)
  expect(moved.plane.data).toBe(buffer) // one buffer per field: no allocation per pack
  expect(f.wave).toEqual(copy[0])
  expect(f.water).toEqual(copy[1])
})

test('the display tilt is bounded, monotonic and zero for a flat sea', () => {
  expect(waterTilt(0)).toBe(0)
  let last = 0
  // Strictly increasing up to the ceiling slope (0.1), then held at the bound.
  for (const s of [1e-8, 1e-6, 1e-5, 1e-4, 1e-3, 1e-2, .1, 1, 10]) {
    const t = waterTilt(s)
    if (s <= FORCE_SURFACE.slopeCeiling) expect(t).toBeGreaterThan(last)
    else expect(t).toBe(last)
    expect(t).toBeLessThanOrEqual(FORCE_SURFACE.tilt)
    last = t
  }
  // The old fixed gain made a 1e-4 tsunami slope a 3:1 normal; the bounded tilt keeps any slope below the Stokes angle.
  expect(waterTilt(1e-4)).toBeLessThan(.45)
})

test('a real tsunami in the deep ocean tilts the surface without painting foam; a still field repacks to the same plane', () => {
  const forces = createPlanetForces({width: 512, height: 256})
  const cache = createWaterPlaneCache()
  forces.apply({kind: 'tsunami', lon: 0, lat: 0, radiusDeg: 8, strength: 1})
  for (let i = 0; i < 20; i++) forces.step(1 / 30)
  const {plane} = cache.update(forces)
  expect(peakWaterSlope(plane)).toBeGreaterThan(0)
  expect(plane.foam).toBeLessThan(.01)
  const snapshot = plane.data.slice()
  forces.reset()
  cache.update(forces)
  expect(plane.data.every(v => v === 0)).toBe(true)
  expect(snapshot.some(v => v !== 0)).toBe(true)
})

test('the CPU reconstruction is the bounded B-spline: no overshoot at a step, the seam wraps', () => {
  const w = 16, h = 8, data = new Float32Array(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[(y * w + x) * 4 + 1] = x < 8 ? 1 : 0
  const out = new Float64Array(4)
  for (let i = 0; i <= 200; i++) {
    sampleCubicGrid(data, w, h, 4, i / 200, .5, out)
    expect(out[1]).toBeGreaterThanOrEqual(-1e-12)
    expect(out[1]).toBeLessThanOrEqual(1 + 1e-12)
  }
  const west = new Float64Array(4), east = new Float64Array(4)
  sampleCubicGrid(data, w, h, 4, 1e-9, .5, west)
  sampleCubicGrid(data, w, h, 4, 1 - 1e-9, .5, east)
  expect(west[1]).toBeCloseTo(east[1], 6)
})

test('the shader uses the shared sea surface and draws the heat and the sea under the cloud deck', () => {
  const source = earthFragment(EARTH_INVERSES.orthographic)
  expect(source).not.toContain('WAVE_TILT')
  expect(source).not.toContain('30000')
  expect(source).toContain('vec4 ocCubicGrid(')
  expect(source).toContain('vec2 ocWaterTilt(')
  expect(source).toContain('ocCubicGrid(uWave,uv,ft)')
  // Foam comes from the packed breaking coverage, not from a smoothstep of an amplified slope.
  expect(source).not.toMatch(/smoothstep\([^)]*\)\*smoothstep\(\.4,3\.,wave\)/)
  const heat = source.indexOf('col+=ocHotRock(heat)'), deck = source.indexOf('col=mix(col,cloudCol*ecl,cloudA)')
  const glint = source.indexOf('col+=water*sunCol*spec')
  expect(heat).toBeGreaterThan(0)
  expect(deck).toBeGreaterThan(heat)
  expect(deck).toBeGreaterThan(glint)
})
