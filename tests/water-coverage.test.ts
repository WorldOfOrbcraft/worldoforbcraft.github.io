import {expect, test} from 'bun:test'
import {grayLevelFor, grayPyramid, grayTexel, waterMaskProblem, WATER_MASK_MAX, WATER_MASK_MIN} from '../src/coverage'
import {cloudPyramid, cloudTexel} from '../src/canvasCloud'

/** A deterministic mask with coasts, a thin river and fractional cells. */
function sample(width: number) {
  const height = width / 2, data = new Uint8Array(width * height)
  let s = 12345
  for (let i = 0; i < data.length; i++) {
    s = (s * 1103515245 + 12345) >>> 0
    const x = i % width
    data[i] = x < width / 3 ? 255 : x === width / 2 ? 77 : (s >>> 24) < 40 ? s & 255 : 0
  }
  return {width, height, data}
}

test('the pyramid starts at the caller\'s array, never writes it, and keeps the water fraction at every level', () => {
  const {width, height, data} = sample(1024)
  const copy = data.slice()
  const levels = grayPyramid(data, width, height)
  expect(levels[0].data).toBe(data)
  expect(levels.map(l => [l.w, l.h])).toEqual([[1024, 512], [512, 256], [256, 128], [128, 64], [64, 32]])
  expect(data).toEqual(copy)
  const mean = (a: Uint8Array) => a.reduce((s, v) => s + v, 0) / a.length
  // Each 2 × 2 box rounds to the nearest byte: the mean moves by at most half a step per level.
  for (let k = 1; k < levels.length; k++) expect(Math.abs(mean(levels[k].data) - mean(data))).toBeLessThanOrEqual(.5 * k)
  // A box of four cells is their rounded mean.
  const l1 = levels[1].data
  for (const [x, y] of [[0, 0], [170, 33], [256, 100], [511, 255]]) {
    const a = 2 * y * width + 2 * x
    expect(l1[y * 512 + x]).toBe((data[a] + data[a + 1] + data[a + width] + data[a + width + 1] + 2) >> 2)
  }
})

test('lookups are cell-centred, wrap across the antimeridian and clamp at the poles', () => {
  const width = 512, height = 256, data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) { data[y * width] = 200; data[y * width + width - 1] = 100 }
  data[3 * width + 7] = 255
  const [level] = grayPyramid(data, width, height)
  // Exactly the cell at its centre.
  expect(grayTexel(level, 7.5 / width, 3.5 / height)).toBeCloseTo(255, 9)
  // Halfway between the last and the first column: across the antimeridian, not across the map.
  expect(grayTexel(level, 0, .5)).toBeCloseTo(150, 9)
  expect(grayTexel(level, 1, .5)).toBeCloseTo(150, 9)
  // Above the first row centre the first row holds.
  expect(grayTexel(level, .5 / width, 0)).toBeCloseTo(200, 9)
})

test('the level follows the footprint: one cell per raster pixel, with the day image\'s bias', () => {
  const {width, height, data} = sample(2048)
  const levels = grayPyramid(data, width, height)
  const cellsPerRadian = width / (2 * Math.PI)
  expect(grayLevelFor(levels, width, cellsPerRadian * 4).w).toBe(2048)
  expect(grayLevelFor(levels, width, cellsPerRadian).w).toBe(2048)
  expect(grayLevelFor(levels, width, cellsPerRadian / 2).w).toBe(1024)
  expect(grayLevelFor(levels, width, cellsPerRadian / 8).w).toBe(256)
  expect(grayLevelFor(levels, width, 1e-6).w).toBe(64)
})

test('the cloud pyramid is the shared one of its red channel', () => {
  const w = 256, h = 128, rgba = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) { rgba[i * 4] = (i * 37) & 255; rgba[i * 4 + 1] = 9; rgba[i * 4 + 2] = 200 }
  const red = new Uint8Array(w * h).map((_, i) => rgba[i * 4])
  const clouds = cloudPyramid(rgba, w, h), shared = grayPyramid(red, w, h)
  expect(clouds.map(l => [l.w, l.h, ...l.data])).toEqual(shared.map(l => [l.w, l.h, ...l.data]))
  expect(cloudTexel(clouds[1], .3, .7)).toBe(grayTexel(shared[1], .3, .7))
})

test('masks are taken only as 2:1 byte grids within the published range and the renderer\'s limit', () => {
  const ok = (width: number) => ({width, height: width / 2, data: new Uint8Array(width * width / 2)})
  for (const w of [WATER_MASK_MIN, 1024, 2048, 4096, WATER_MASK_MAX]) expect(waterMaskProblem(ok(w))).toBe('')
  expect(waterMaskProblem(ok(256))).toContain('outside')
  expect(waterMaskProblem(ok(16384))).toContain('outside')
  expect(waterMaskProblem(ok(4096), 2048)).toContain('outside')
  expect(waterMaskProblem({width: 1024, height: 1024, data: new Uint8Array(1024 * 1024)})).toContain('2:1')
  expect(waterMaskProblem({width: 1024, height: 512, data: new Uint8Array(10)})).toContain('cells')
  expect(waterMaskProblem({width: 1024, height: 512, data: new Uint8ClampedArray(1024 * 512) as unknown as Uint8Array})).toContain('Uint8Array')
  expect(waterMaskProblem({width: 1024.5, height: 512.25, data: new Uint8Array(1)})).toContain('2:1')
})
