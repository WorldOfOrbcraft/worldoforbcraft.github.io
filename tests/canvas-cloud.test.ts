import {expect, test} from 'bun:test'
import {advectedLonLat, createAdvectedForces, surfaceTransportOf} from '@dajiaohuang/orbcraft/simulation/forces'
import {CLOUD_H, CLOUD_W, cloudFade, cloudPyramid, cloudSample, cloudTexel, prepareTransport, sampleCloud, transportMoves,
  type CloudFrame} from '../src/canvasCloud'

const D2R = Math.PI / 180
/** An RGBA image whose red channel is `f(lonDeg, latDeg)` at each texel centre; green and blue hold junk. */
function image(f: (lon: number, lat: number) => number, w = CLOUD_W, h = CLOUD_H) {
  const px = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4
    px[o] = f(-180 + (x + .5) * 360 / w, 90 - (y + .5) * 180 / h); px[o + 1] = 7; px[o + 2] = 200; px[o + 3] = 255
  }
  return px
}
const dir = (lon: number, lat: number): [number, number, number] =>
  [Math.cos(lat * D2R) * Math.cos(lon * D2R), Math.cos(lat * D2R) * Math.sin(lon * D2R), Math.sin(lat * D2R)]
function alpha(frame: CloudFrame, lon: number, lat: number) {
  const out = cloudSample()
  sampleCloud(frame, ...dir(lon, lat), lon * D2R, lat * D2R, out)
  return out
}
// A cloud band from 30 °E to 40 °E between 20 °S and 20 °N, and a strip across the antimeridian.
const BAND = image((lon, lat) => (lon > 30 && lon < 40 && Math.abs(lat) < 20) || Math.abs(lon) > 177 ? 255 : 0)

test('the pyramid keeps the red channel, halves cleanly and never writes its input', () => {
  const copy = BAND.slice()
  const levels = cloudPyramid(BAND, CLOUD_W, CLOUD_H)
  expect(BAND).toEqual(copy)
  expect(levels.map(l => l.w)).toEqual([1024, 512, 256, 128, 64])
  expect(levels[0].data.length).toBe(CLOUD_W * CLOUD_H)
  expect(Math.max(...levels[0].data)).toBe(255)
  expect(() => cloudPyramid(BAND, 2048, 1024)).toThrow(RangeError)
})

test('without wind the image lies where it was observed, wraps the antimeridian and is opaque to .97 at most', () => {
  const level = cloudPyramid(BAND, CLOUD_W, CLOUD_H)[0]
  const frame: CloudFrame = {level, opacity: 1}
  expect(alpha(frame, 35, 0).alpha).toBeCloseTo(.97, 6)
  expect(alpha(frame, 35, 0).lon).toBeCloseTo(35, 9)
  expect(alpha(frame, 25, 0).alpha).toBe(0)
  expect(alpha(frame, 35, 30).alpha).toBe(0)
  expect(alpha(frame, 179.9, 10).alpha).toBeGreaterThan(.9)
  expect(alpha(frame, -179.9, 10).alpha).toBeGreaterThan(.9)
  expect(alpha({level, opacity: .5}, 35, 0).alpha).toBeCloseTo(.5, 6)
  // Texel centres read their own value; u wraps and v clamps.
  expect(cloudTexel(level, (35 + 180) / 360, .5)).toBe(255)
  expect(cloudTexel(level, (35 + 180) / 360 + 1, .5)).toBe(255)
  expect(cloudTexel(level, .5, -1)).toBe(cloudTexel(level, .5, 0))
})

test('a fixed back-trace moves the read point exactly as advectedLonLat, and a zero one restores the image', () => {
  const level = cloudPyramid(BAND, CLOUD_W, CLOUD_H)[0]
  const W = 64, H = 32, east = new Float32Array(W * H), north = new Float32Array(W * H)
  // Air everywhere came from 12° to the west: eastward wind.
  east.fill(-12 * D2R)
  const raw = {width: W, height: H, east, north}
  const frame: CloudFrame = {level, opacity: 1, transport: prepareTransport(raw)}
  expect(transportMoves(raw)).toBe(true)
  const s = alpha(frame, 45, 0), o = advectedLonLat(45, 0, east[0], 0, new Float64Array(2))
  expect(s.lon).toBeCloseTo(o[0], 9)
  expect(s.lat).toBeCloseTo(o[1], 9)
  expect(s.lon).toBeCloseTo(33, 4)
  // The band now covers 42 … 52 °E and has left 30 … 40 °E.
  expect(alpha(frame, 47, 0).alpha).toBeGreaterThan(.9)
  expect(alpha(frame, 35, 0).alpha).toBe(0)
  // Pure time: the same frame gives the same sample however often it is read.
  for (let i = 0; i < 3; i++) expect(alpha(frame, 47, 5)).toEqual(alpha(frame, 47, 5))
  east.fill(0)
  expect(transportMoves(raw)).toBe(false)
  expect(prepareTransport(raw)).toBeUndefined()
  expect(alpha({level, opacity: 1, transport: prepareTransport(raw)}, 35, 0)).toEqual(alpha({level, opacity: 1}, 35, 0))
})

test('the moving mask covers every node a bilinear lookup reads, across the antimeridian, and skips still air exactly', () => {
  const level = cloudPyramid(BAND, CLOUD_W, CLOUD_H)[0]
  const W = 36, H = 18, east = new Float32Array(W * H), north = new Float32Array(W * H)
  // One moving cell at the last column (just west of 180°): its neighbours wrap to the first column.
  east[9 * W + W - 1] = -5 * D2R; north[9 * W + W - 1] = 2 * D2R
  const t = prepareTransport({width: W, height: H, east, north})!
  expect(t.moving[9 * W]).toBe(1)
  expect(t.moving[8 * W + W - 2]).toBe(1)
  expect(t.moving[9 * W + 5]).toBe(0)
  // Against a lookup with no mask: every sample on a fine lattice agrees.
  const full = {...t, moving: new Uint8Array(W * H).fill(1)}
  for (let lat = -89; lat <= 89; lat += 1.7) for (let lon = -180; lon < 180; lon += 1.3) {
    const a = alpha({level, opacity: 1, transport: t}, lon, lat), b = alpha({level, opacity: 1, transport: full}, lon, lat)
    expect(a.lon).toBe(b.lon)
    expect(a.lat).toBe(b.lat)
  }
  // A transport that is not written by preparing it.
  expect(east[9 * W + W - 1]).toBe(Math.fround(-5 * D2R))
})

test('the shadow falls from the cloud a little towards the sun', () => {
  const level = cloudPyramid(image(lon => lon > 30 && lon < 31 ? 255 : 0), CLOUD_W, CLOUD_H)[0]
  // Sun far to the east: ground 0.9° west of the cloud strip sees the cloud on its sunward side.
  const lit: CloudFrame = {level, opacity: 1, shadowSun: dir(120, 0)}
  expect(alpha(lit, 29.6, 0).alpha).toBe(0)
  expect(alpha(lit, 29.6, 0).shadow).toBeGreaterThan(.5)
  expect(alpha({level, opacity: 1, shadowSun: dir(-60, 0)}, 29.6, 0).shadow).toBe(0)
  expect(alpha({level, opacity: 1}, 29.6, 0).shadow).toBe(0)
})

test('the fade thins clouds only where the view resolves finer ground than the 2k layer', () => {
  expect(cloudFade(100)).toBe(1)
  expect(cloudFade(5000)).toBeCloseTo(.4, 9)
  expect(cloudFade(1500)).toBeGreaterThan(.4)
})

test('the forces\' transport carries the clouds downwind, and a reset brings them back', () => {
  const level = cloudPyramid(image(lon => lon > -50 && lon < -30 ? 255 : 0), CLOUD_W, CLOUD_H)[0]
  const forces = createAdvectedForces({material: 'ocean', width: 256, height: 128})
  const transport = surfaceTransportOf(forces)!
  expect(transport).toBeDefined()
  const before = Array.from({length: 61}, (_, i) => alpha({level, opacity: 1}, -70 + i, 20).alpha)
  forces.apply({kind: 'storm', lon: -40, lat: 20, radiusDeg: 8, strength: 1, spin: 1})
  for (let i = 0; i < 30; i++) forces.step(1 / 30)
  expect(transportMoves(transport)).toBe(true)
  const frame: CloudFrame = {level, opacity: 1, transport: prepareTransport(transport)}
  const after = Array.from({length: 61}, (_, i) => alpha(frame, -70 + i, 20).alpha)
  expect(after.some((a, i) => Math.abs(a - before[i]) > .05)).toBe(true)
  forces.reset()
  expect(transportMoves(transport)).toBe(false)
  const cleared: CloudFrame = {level, opacity: 1, transport: prepareTransport(transport)}
  expect(Array.from({length: 61}, (_, i) => alpha(cleared, -70 + i, 20).alpha)).toEqual(before)
})

test('the shadow point agrees with the shader\'s exact offset everywhere, poles and antimeridian included', () => {
  // A smooth image (no hard edges), so a texel-scale error would show as a density error.
  const level = cloudPyramid(image((lon, lat) => 128 + 120 * Math.sin(lon * D2R * 5) * Math.cos(lat * D2R * 4)), CLOUD_W, CLOUD_H)[0]
  const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
  let worst = 0
  for (const sun of [dir(40, 10), dir(-170, -60), dir(0, 89)]) for (let lat = -89.5; lat <= 89.5; lat += 2.5) for (let lon = -179.5; lon < 180; lon += 3.5) {
    const c = dir(lon, lat), k = sun[0] * c[0] + sun[1] * c[1] + sun[2] * c[2]
    const s = [0, 1, 2].map(i => c[i] + .0157 * (sun[i] - k * c[i])), n = Math.hypot(...s)
    const u = Math.atan2(s[1] / n, s[0] / n) / (2 * Math.PI) + .5, v = .5 - Math.asin(s[2] / n) / Math.PI
    const exact = ss(.1, .8, cloudTexel(level, u, v) / 255)
    worst = Math.max(worst, Math.abs(alpha({level, opacity: 1, shadowSun: sun}, lon, lat).shadow - exact))
  }
  expect(worst).toBeLessThan(.01)
})
