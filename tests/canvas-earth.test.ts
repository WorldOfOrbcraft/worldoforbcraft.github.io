import {afterEach, expect, test} from 'bun:test'
import {createAdvectedForces, createPlanetForces, surfaceTransportOf} from '@dajiaohuang/orbcraft/simulation/forces'
import type {EarthView} from '../src/earth'
import {CANVAS_EARTH_LIMITS, createCanvasEarth, rasterDirections, type CanvasEarth} from '../src/canvasEarth'
import {projectionFor, unprojectPoint} from '../src/navigation'

// ── stand-ins for the browser: fetch, createImageBitmap, OffscreenCanvas and the page's 2D canvas ──────────────────
type Texture = (x: number, y: number) => [number, number, number]
const realFetch = globalThis.fetch
const realBitmap = (globalThis as {createImageBitmap?: unknown}).createImageBitmap
const realOffscreen = (globalThis as {OffscreenCanvas?: unknown}).OffscreenCanvas

interface Put { width: number, height: number, data: Uint8ClampedArray }
let puts: Put[] = []
let urls: string[] = []
let lastRegion = {x: 0, y: 0, width: 1, height: 1}
const created: CanvasEarth[] = []

class FakeOffscreen {
  pixels: Uint8ClampedArray
  constructor(public width: number, public height: number) { this.pixels = new Uint8ClampedArray(width * height * 4) }
  getContext() {
    const self = this
    return {
      imageSmoothingQuality: 'low',
      drawImage(source: {pixels: Uint8ClampedArray}) { self.pixels = source.pixels },
      getImageData() { return {data: self.pixels, width: self.width, height: self.height} },
      createImageData(width: number, height: number) { return {data: new Uint8ClampedArray(width * height * 4), width, height} },
      putImageData(image: Put) { puts.push({width: image.width, height: image.height, data: new Uint8ClampedArray(image.data)}) },
    }
  }
}

function install(files: Record<string, Texture | 'fail'>) {
  urls = []
  puts = []
  globalThis.fetch = (async (input: string) => {
    urls.push(String(input))
    const name = String(input).split('/').pop()!
    const t = files[name]
    if (!t || t === 'fail') throw new TypeError('offline')
    return {ok: true, blob: async () => ({name})}
  }) as unknown as typeof fetch
  ;(globalThis as {createImageBitmap?: unknown}).createImageBitmap = async (blob: {name: string}) => {
    const texture = files[blob.name] as Texture
    const pixels = new Uint8ClampedArray(1024 * 512 * 4)
    for (let y = 0; y < 512; y++) for (let x = 0; x < 1024; x++) {
      const [r, g, b] = texture(x, y), o = (y * 1024 + x) * 4
      pixels[o] = r; pixels[o + 1] = g; pixels[o + 2] = b; pixels[o + 3] = 255
    }
    return {width: 1024, height: 512, pixels, close() {}}
  }
  ;(globalThis as {OffscreenCanvas?: unknown}).OffscreenCanvas = FakeOffscreen
}

afterEach(() => {
  for (const earth of created.splice(0)) earth.dispose()
  globalThis.fetch = realFetch
  ;(globalThis as {createImageBitmap?: unknown}).createImageBitmap = realBitmap
  ;(globalThis as {OffscreenCanvas?: unknown}).OffscreenCanvas = realOffscreen
})

function fakePage(width: number, height: number, with2d = true) {
  const calls: Array<[string, ...unknown[]]> = []
  const state: Record<string, unknown> = {}
  const log = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]) }
  const ctx = {
    save: log('save'), restore: log('restore'), beginPath: log('beginPath'), moveTo: log('moveTo'), lineTo: log('lineTo'),
    closePath: log('closePath'), arc: log('arc'), clip: log('clip'), fill: log('fill'), stroke: log('stroke'),
    setTransform: log('setTransform'), clearRect: log('clearRect'),
    drawImage: (...a: unknown[]) => { calls.push(['drawImage', ...a]); lastRegion = {x: a[5] as number, y: a[6] as number, width: a[7] as number, height: a[8] as number} },
    createRadialGradient: (...args: unknown[]) => { calls.push(['createRadialGradient', ...args]); return {addColorStop: log('addColorStop')} },
    set imageSmoothingEnabled(v: boolean) { state.smoothing = v },
    set imageSmoothingQuality(v: string) { state.quality = v },
    set fillStyle(v: unknown) { state.fill = v },
    set strokeStyle(v: unknown) { state.stroke = v },
    set lineWidth(v: number) { state.lineWidth = v },
    set lineJoin(v: string) { state.lineJoin = v },
  }
  const canvas = {width, height, getContext: (kind: string) => kind === '2d' && with2d ? ctx : null} as unknown as HTMLCanvasElement
  const count = (name: string) => calls.filter(([n]) => n === name).length
  return {canvas, calls, count, state}
}

const TEXTURES = {
  // West red, east green, a blue north cap, magenta and cyan strips either side of the antimeridian.
  marks: ((x, y) => y < 64 ? [40, 40, 200] : x < 4 ? [200, 40, 200] : x >= 1020 ? [40, 200, 200] : x < 512 ? [200, 40, 40] : [40, 200, 40]) as Texture,
  land: (() => [80, 130, 60]) as Texture,
  sea: (() => [10, 40, 110]) as Texture,
}

const flat: EarthView = {
  width: 400, height: 300, longitude: 0, latitude: 0, zoom: 3, projection: 'orthographic', time: 0, sun: [0, 0], clouds: 0,
  atmosphere: false, mode: 'natural', seaLevel: 0, grid: false, lighting: false,
}
const view = (extra: Partial<EarthView> = {}): EarthView => ({...flat, ...extra})
const forcesOf = () => createPlanetForces({width: 512, height: 256})
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function setup(files: Record<string, Texture | 'fail'>, size: [number, number] = [400, 300]) {
  install(files)
  let changes = 0
  const page = fakePage(...size)
  const earth = createCanvasEarth(page.canvas, () => { changes++ })!
  created.push(earth)
  await wait(20)
  return {earth, page, changes: () => changes}
}

/** The colour of the last raster at a CSS pixel of the view. */
function pixel(v: EarthView, px: number, py: number): [number, number, number, number] {
  const last = puts[puts.length - 1], r = lastRegion
  // Off the raster's region nothing was drawn: transparent.
  if (px < r.x || py < r.y || px >= r.x + r.width || py >= r.y + r.height) return [0, 0, 0, 0]
  const i = Math.min(last.width - 1, Math.floor((px - r.x) / r.width * last.width)), j = Math.min(last.height - 1, Math.floor((py - r.y) / r.height * last.height))
  const o = (j * last.width + i) * 4
  return [last.data[o], last.data[o + 1], last.data[o + 2], last.data[o + 3]]
}
const at = (v: EarthView, lon: number, lat: number) => projectionFor(v)([lon, lat])!
const dominant = ([r, g, b]: number[]) => r > g + 40 && r > b + 40 ? 'red' : g > r + 40 && g > b + 40 ? 'green' : b > r + 40 && b > g + 40 ? 'blue'
  : r > g + 40 && b > g + 40 ? 'magenta' : g > r + 40 && b > r + 40 ? 'cyan' : 'mixed'
const luma = ([r, g, b]: number[]) => .2126 * r + .7152 * g + .0722 * b

// ── geometry ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const VIEWS: EarthView[] = [
  view({projection: 'orthographic', longitude: 10, latitude: 20, zoom: 2}),
  view({projection: 'orthographic', longitude: -175, latitude: 89.99, zoom: 1.2}),
  view({projection: 'orthographic', longitude: 0, latitude: -45, zoom: 0}),
  view({projection: 'equal-earth', longitude: -150, latitude: 30, zoom: 1}),
  view({projection: 'equal-earth', longitude: 180, latitude: -40, zoom: .5}),
  view({projection: 'equal-earth', longitude: 20, latitude: 0, zoom: 0, width: 800, height: 500}),
  view({projection: 'mercator', longitude: 170, latitude: 60, zoom: 2}),
  view({projection: 'mercator', longitude: 0, latitude: -80, zoom: 0}),
  view({projection: 'mercator', longitude: -90, latitude: 0, zoom: 1.7, width: 640, height: 480}),
]

test('every raster pixel inverts the camera and the map exactly as unprojectPoint and projectionFor do', () => {
  for (const v of VIEWS) {
    const rw = 80, rh = 60, {dir, mask, covered} = rasterDirections(v, rw, rh)
    const p = projectionFor(v)
    let counted = 0, forward = 0
    for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) {
      const px = (i + .5) * v.width / rw, py = (j + .5) * v.height / rh, q = j * rw + i
      const expected = unprojectPoint(v, px, py)
      expect(mask[q] === 1).toBe(expected !== null)
      if (!expected) continue
      counted++
      const lon = expected[0] * Math.PI / 180, lat = expected[1] * Math.PI / 180
      const dot = Math.cos(lat) * Math.cos(lon) * dir[q * 3] + Math.cos(lat) * Math.sin(lon) * dir[q * 3 + 1] + Math.sin(lat) * dir[q * 3 + 2]
      expect(dot).toBeGreaterThan(1 - 1e-6)
      expect(Math.hypot(dir[q * 3], dir[q * 3 + 1], dir[q * 3 + 2])).toBeCloseTo(1, 5)
      // The d3 projection of the vectors puts that direction back under the same pixel.
      const back = p([expected[0], expected[1]])
      if (back && Number.isFinite(back[0]) && (q % 7 === 0)) {
        forward++
        expect(Math.hypot(back[0] - px, back[1] - py)).toBeLessThan(.05)
      }
    }
    expect(counted).toBe(covered)
    expect(covered).toBeGreaterThan(rw * rh * .02)
    expect(forward).toBeGreaterThan(0)
  }
})

test('the covered area is the map: a disc, the Equal Earth outline, the Mercator square', () => {
  const area = (v: EarthView) => rasterDirections(v, 200, 150).covered / (200 * 150) * v.width * v.height
  const ortho = view({zoom: 2, projection: 'orthographic', width: 900, height: 900}), radius = 256 * 4 / Math.PI
  expect(area(ortho) / (Math.PI * radius * radius)).toBeCloseTo(1, 1)
  const equal = view({zoom: 0, projection: 'equal-earth', width: 600, height: 400}), unit = 256 / 5.413259967393
  // Equal Earth is equal-area: the map holds 4π square units, and the world is 256 px wide at zoom 0.
  const outline = projectionFor(equal)
  const box = [outline([-180, 0])!, outline([180, 0])!, outline([0, 90])!, outline([0, -90])!]
  expect(Math.abs(box[1][0] - box[0][0])).toBeCloseTo(256, 0)
  expect(area(equal) / (Math.PI * unit * unit * 4 * 1.0)).toBeGreaterThan(.97)
  const merc = view({zoom: 0, projection: 'mercator'})
  expect(area(merc) / (256 * 256)).toBeCloseTo(1, 1)
})

test('a raster of a sub-region holds exactly the pixels of the full raster that fall in it', () => {
  for (const v of VIEWS.slice(0, 9)) {
    const full = rasterDirections(v, 160, 120), region = {x: v.width / 4, y: v.height / 4, width: v.width / 2, height: v.height / 2}
    const part = rasterDirections(v, 80, 60, region)
    for (let j = 0; j < 60; j++) for (let i = 0; i < 80; i++) {
      // A pixel of the region is the one the full raster has at twice the resolution, give or take its half-pixel offset.
      const q = j * 80 + i, e = unprojectPoint(v, region.x + (i + .5) * region.width / 80, region.y + (j + .5) * region.height / 60)
      expect(part.mask[q] === 1).toBe(e !== null)
      if (!e) continue
      const lon = e[0] * Math.PI / 180, lat = e[1] * Math.PI / 180
      expect(Math.cos(lat) * Math.cos(lon) * part.dir[q * 3] + Math.cos(lat) * Math.sin(lon) * part.dir[q * 3 + 1] + Math.sin(lat) * part.dir[q * 3 + 2]).toBeGreaterThan(1 - 1e-6)
    }
    expect(full.covered).toBeGreaterThan(0)
  }
})

test('a camera past the pole or the Mercator limit is held at the limit like navigation.ts', () => {
  for (const [projection, latitude] of [['orthographic', 95], ['equal-earth', -120], ['mercator', 89]] as const) {
    const v = view({projection, latitude, longitude: 33, zoom: 2})
    const {dir, mask} = rasterDirections(v, 40, 30)
    for (let j = 0; j < 30; j++) for (let i = 0; i < 40; i++) {
      const q = j * 40 + i, e = unprojectPoint(v, (i + .5) * 10, (j + .5) * 10)
      expect(mask[q] === 1).toBe(e !== null)
      if (e) expect(Math.hypot(dir[q * 3], dir[q * 3 + 1], dir[q * 3 + 2])).toBeCloseTo(1, 5)
    }
  }
})

test('the raster is Orbcraft\'s globe inverse: d3\'s own inverse agrees, and the buffers are reused, not reallocated', () => {
  for (const v of VIEWS) {
    const rw = 64, rh = 48, first = rasterDirections(v, rw, rh)
    // An independent reference: the d3 projection of the vectors, inverted by d3.
    const p = projectionFor(v)
    let compared = 0
    for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) {
      const q = j * rw + i
      if (!first.mask[q]) continue
      const ll = p.invert!([(i + .5) * v.width / rw, (j + .5) * v.height / rh])
      if (!ll || !Number.isFinite(ll[0])) continue
      compared++
      // Float32 directions: normalized first, then the angle to d3's point is below 1e-5 rad (about 6 m on the Earth).
      const lon = ll[0] * Math.PI / 180, lat = ll[1] * Math.PI / 180, x = first.dir[q * 3], y = first.dir[q * 3 + 1], z = first.dir[q * 3 + 2]
      expect((Math.cos(lat) * Math.cos(lon) * x + Math.cos(lat) * Math.sin(lon) * y + Math.sin(lat) * z) / Math.hypot(x, y, z))
        .toBeGreaterThan(1 - 5e-11)
    }
    expect(compared).toBeGreaterThan(first.covered * .9)
    // The same buffers come back, filled with the same values.
    const again = rasterDirections(v, rw, rh, undefined, first)
    expect(again.dir).toBe(first.dir)
    expect(again.mask).toBe(first.mask)
    expect(again.covered).toBe(first.covered)
  }
  const bad = rasterDirections(view({zoom: NaN}), 10, 10)
  expect(bad.covered).toBe(0)
  expect(bad.mask.every(m => m === 0)).toBe(true)
})

// ── the renderer ─────────────────────────────────────────────────────────────────────────────────────────────────────
test('a canvas without a 2D context gives no renderer', () => {
  install({})
  expect(createCanvasEarth(fakePage(10, 10, false).canvas, () => {})).toBeUndefined()
})

test('the declared limits are not empty and the backend says what it is', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  expect(earth.backend).toBe('canvas2d')
  expect(CANVAS_EARTH_LIMITS).not.toContain('clouds')
  expect(CANVAS_EARTH_LIMITS).not.toContain('cloud-transport')
  expect(CANVAS_EARTH_LIMITS).toContain('detail-tiles')
})

test('the day image is the only request at start, and it lands in the right place on every map', async () => {
  const {earth, page, changes} = await setup({'day-1024.jpg': TEXTURES.marks})
  expect(urls).toEqual(['./assets/surface/day-1024.jpg'])
  expect(earth.stats()).toEqual({resolution: 1024, loaded: 1, pending: 0})
  expect(changes()).toBeGreaterThan(0)
  const forces = forcesOf()
  const cases: Array<[Partial<EarthView>, number, number, string]> = []
  for (const projection of ['orthographic', 'equal-earth', 'mercator'] as const) {
    cases.push([{projection, longitude: -10, latitude: 20}, -12, 22, 'red'])
    cases.push([{projection, longitude: 10, latitude: 20}, 12, 22, 'green'])
    cases.push([{projection, longitude: 0, latitude: 70}, 3, 74, 'blue'])
    cases.push([{projection, longitude: 180, latitude: 0}, -179.5, 0, 'magenta'])
    cases.push([{projection, longitude: 180, latitude: 0}, 179.5, 0, 'cyan'])
    cases.push([{projection, longitude: -179, latitude: 30}, 179.5, 31, 'cyan'])
  }
  for (const [extra, lon, lat, expected] of cases) {
    const v = view({zoom: 3, ...extra})
    earth.render(v, forces)
    const [x, y] = at(v, lon, lat)
    expect(`${extra.projection} ${lon},${lat} in view ${x > 0 && x < v.width && y > 0 && y < v.height}`).toContain('in view true')
    const colour = pixel(v, x, y)
    expect(`${extra.projection} ${lon},${lat} ${dominant(colour)}`).toBe(`${extra.projection} ${lon},${lat} ${expected}`)
    expect(colour[3]).toBe(255)
  }
  expect(page.count('drawImage')).toBe(cases.length)
})

test('the background is transparent: nothing is painted off the globe or outside the world', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  const forces = forcesOf()
  const globe = view({zoom: 1, atmosphere: true})
  earth.render(globe, forces)
  expect(pixel(globe, 2, 2)[3]).toBe(0)
  expect(pixel(globe, 398, 298)[3]).toBe(0)
  expect(pixel(globe, 200, 150)[3]).toBe(255)
  const merc = view({zoom: 0, projection: 'mercator'})
  earth.render(merc, forces)
  expect(pixel(merc, 10, 150)[3]).toBe(0)
  expect(pixel(merc, 390, 150)[3]).toBe(0)
  expect(pixel(merc, 200, 5)[3]).toBe(0)
  expect(pixel(merc, 200, 150)[3]).toBe(255)
  const equal = view({zoom: 0, projection: 'equal-earth'})
  earth.render(equal, forces)
  expect(pixel(equal, 5, 5)[3]).toBe(0)
  expect(pixel(equal, 200, 150)[3]).toBe(255)
})

test('the raster is drawn inside the exact outline, in CSS pixels, at the canvas device ratio', async () => {
  const {earth, page} = await setup({'day-1024.jpg': TEXTURES.land}, [800, 600])
  const v = view({zoom: 1, atmosphere: true, grid: false})
  earth.render(v, forcesOf())
  const names = page.calls.map(([n]) => n)
  expect(page.calls.some(([n, a, b, c, d]) => n === 'setTransform' && a === 2 && b === 0 && c === 0 && d === 2)).toBe(true)
  const clip = names.indexOf('clip'), draw = names.indexOf('drawImage')
  expect(clip).toBeGreaterThan(names.indexOf('save'))
  expect(draw).toBeGreaterThan(clip)
  expect(names.indexOf('restore')).toBeGreaterThan(draw)
  expect(names.filter(n => n === 'save').length).toBe(names.filter(n => n === 'restore').length)
  const image = page.calls[draw]
  expect(image.slice(2, 6)).toEqual([0, 0, puts[0].width, puts[0].height])
  // The raster covers the map's bounds: a globe of radius 163 px (zoom 1), not the 400 × 300 viewport.
  const [x, y, w, h] = image.slice(6) as number[]
  expect(w).toBeLessThan(340); expect(w).toBeGreaterThan(320); expect(h).toBeLessThanOrEqual(300)
  expect(Math.abs(x + w / 2 - 200)).toBeLessThan(2); expect(Math.abs(y + h / 2 - 150)).toBeLessThan(2)
  // The whole canvas is cleared first, in device pixels, and the halo of a globe comes before the globe.
  expect(page.calls.find(([n]) => n === 'clearRect')!.slice(1)).toEqual([0, 0, 800, 600])
  expect(names.indexOf('createRadialGradient')).toBeLessThan(clip)
  expect(page.state.smoothing).toBe(true)
})

test('an unchanged frame redraws the cached raster; changed inputs compute a new one', async () => {
  const {earth, page} = await setup({'day-1024.jpg': TEXTURES.land})
  const forces = forcesOf()
  const overview = new Int16Array(1024 * 512).fill(100)
  const v = view({zoom: 2})
  earth.render(v, forces)
  earth.render({...v}, forces)
  earth.render(v, forces)
  expect(puts.length).toBe(1)
  expect(page.count('drawImage')).toBe(3)
  earth.render(view({zoom: 2, longitude: .5}), forces)
  expect(puts.length).toBe(2)
  earth.render(view({zoom: 2, longitude: .5, seaLevel: 30}), forces)
  expect(puts.length).toBe(3)
  earth.render(view({zoom: 2, longitude: .5, seaLevel: 30}), forces, overview)
  expect(puts.length).toBe(4)
  earth.render(view({zoom: 2, longitude: .5, seaLevel: 30, grid: true}), forces, overview)
  expect(puts.length).toBe(4) // the graticule is a vector layer
  // A force field that is all zero costs nothing; a field with content does.
  forces.step(1 / 30)
  earth.render(view({zoom: 2, longitude: .5, seaLevel: 30}), forces, overview)
  expect(puts.length).toBe(4)
  forces.apply({kind: 'volcano', lon: 0, lat: 0, radiusDeg: 3, strength: 1})
  for (let i = 0; i < 6; i++) forces.step(1 / 30)
  earth.render(view({zoom: 2, longitude: .5, seaLevel: 30}), forces, overview)
  expect(puts.length).toBe(5)
  // A wrong overview is ignored rather than trusted.
  earth.render(view({zoom: 2, longitude: .5, seaLevel: 30}), forces, new Int16Array(10))
  expect(puts.length).toBe(6)
})

test('lighting follows the sun, and an unlit globe is evenly lit', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  const forces = forcesOf()
  const lit = view({zoom: 1, lighting: true, sun: [0, 0]})
  earth.render(lit, forces)
  const noon = luma(pixel(lit, 200, 150))
  earth.render({...lit, sun: [180, 0]}, forces)
  const midnight = luma(pixel(lit, 200, 150))
  expect(noon).toBeGreaterThan(80)
  expect(midnight).toBeLessThan(8)
  // The sun due east: the east side of the disc is lit, the west side is dark.
  const dusk = {...lit, sun: [90, 0] as [number, number]}
  earth.render(dusk, forces)
  expect(luma(pixel(dusk, 200 + 60, 150))).toBeGreaterThan(luma(pixel(dusk, 200 - 60, 150)) + 40)
  const unlit = view({zoom: 1, lighting: false, sun: [180, 0]})
  earth.render(unlit, forces)
  expect(luma(pixel(unlit, 200, 150))).toBeGreaterThan(80)
  expect(Math.abs(luma(pixel(unlit, 150, 150)) - luma(pixel(unlit, 250, 150)))).toBeLessThan(6)
})

test('the night image is fetched only when the night side or night mode is shown, and lights the cities', async () => {
  const {earth, changes} = await setup({
    'day-1024.jpg': TEXTURES.land,
    'night.jpg': (x, y) => Math.hypot(x - 512, y - 256) < 20 ? [255, 200, 120] : [4, 4, 8],
  })
  const forces = forcesOf()
  // Camera on the subsolar point: the whole visible hemisphere is lit.
  earth.render(view({zoom: 1, lighting: true, sun: [0, 0]}), forces)
  await wait(10)
  expect(urls.some(u => u.endsWith('night.jpg'))).toBe(false)
  const dark = view({zoom: 1, lighting: true, sun: [180, 0]})
  earth.render(dark, forces)
  const before = pixel(dark, 200, 150)
  expect(luma(before)).toBeLessThan(8)
  await wait(30)
  expect(urls.filter(u => u.endsWith('night.jpg')).length).toBe(1)
  const seen = changes()
  expect(earth.stats()).toEqual({resolution: 1024, loaded: 2, pending: 0})
  earth.render(dark, forces)
  expect(luma(pixel(dark, 200, 150))).toBeGreaterThan(60)
  expect(changes()).toBe(seen)
  // The night mode: dark ground, lit cities, the far side stays dark.
  const night = view({zoom: 1, mode: 'night', lighting: true})
  earth.render(night, forces)
  expect(luma(pixel(night, 200, 150))).toBeGreaterThan(60)
  expect(luma(pixel(night, 200 + 70, 150))).toBeLessThan(8)
})

test('night mode asks for the night image even when the sun is up', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land, 'night.jpg': () => [0, 0, 0]})
  earth.render(view({zoom: 1, mode: 'night', sun: [0, 0]}), forcesOf())
  await wait(30)
  expect(urls.filter(u => u.endsWith('night.jpg')).length).toBe(1)
})

test('a flooded solver cell only wets the part of the observed ground below its surface', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land},[192,144])
  const v = view({width:192,height:144})
  const high = new Int16Array(1024 * 512).fill(20), low = new Int16Array(high.length).fill(11)
  const width=64, height=32, n=width*height, groundElevationM=new Float32Array(n).fill(10)
  const dry = createPlanetForces({width,height,elevation:groundElevationM})
  // Two metres over a ten metre mean bed. The 11 m pixels flood, the 20 m ones stay dry.
  const flooded = {...dry,groundElevationM,water:new Float32Array(n).fill(2),wave:new Float32Array(n).fill(2),
    shoreline:{cells:new Float32Array(n).fill(1),count:n,revision:1}}
  earth.render(v,dry,high)
  const originalHigh=pixel(v,96,72)
  earth.render(v,flooded,high)
  expect(pixel(v,96,72)).toEqual(originalHigh)
  earth.render(v,dry,low)
  const originalLow=pixel(v,96,72)
  earth.render(v,flooded,low)
  const under=pixel(v,96,72)
  expect(under[2]).toBeGreaterThan(originalLow[2])
  expect(under[1]).toBeLessThan(originalLow[1])
})

test('sea level floods low land and the source overview is never written', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  const forces = forcesOf()
  const overview = new Int16Array(1024 * 512).fill(100)
  const copy = overview.slice()
  const dry = view({zoom: 1, seaLevel: 0})
  earth.render(dry, forces, overview)
  const land = pixel(dry, 200, 150)
  expect(land[1]).toBeGreaterThan(land[2] + 20)
  const wet = view({zoom: 1, seaLevel: 300})
  earth.render(wet, forces, overview)
  const flooded = pixel(wet, 200, 150)
  expect(flooded[2]).toBeGreaterThan(flooded[1] + 15)
  expect(overview).toEqual(copy)
  // Land the sea left behind (the sea level below the old shore) turns to bare seabed.
  const sea = new Int16Array(1024 * 512).fill(-200)
  earth.render(view({zoom: 1, seaLevel: -400}), forces, sea)
  const seabed = pixel(view({zoom: 1}), 200, 150)
  expect(seabed[0]).toBeGreaterThan(seabed[2])
})

test('without imagery a plain palette from ETOPO, or a deep ocean, stands in', async () => {
  const {earth} = await setup({'day-1024.jpg': 'fail'})
  const forces = forcesOf()
  const v = view({zoom: 1})
  earth.render(v, forces)
  const ocean = pixel(v, 200, 150)
  expect(ocean[2]).toBeGreaterThan(ocean[0] + 20)
  expect(ocean[3]).toBe(255)
  const land = new Int16Array(1024 * 512).fill(300)
  earth.render(v, forces, land)
  const ground = pixel(v, 200, 150)
  expect(ground[1]).toBeGreaterThan(ground[2] + 20)
  expect(earth.stats()).toEqual({resolution: 0, loaded: 0, pending: 0})
})

test('a failed image is requested once, not again by every frame', async () => {
  const {earth} = await setup({'day-1024.jpg': 'fail'})
  const forces = forcesOf()
  for (let i = 0; i < 15; i++) { earth.render(view({zoom: 1, longitude: i}), forces); await wait(1) }
  expect(urls.filter(u => u.endsWith('day-1024.jpg')).length).toBe(1)
  expect(puts.length).toBe(15)
})

test('a subaerial vent heats solid land and a submerged vent cannot glow through the water', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  // Match the solver to the land texture. Its default bed is four kilometres under water.
  const forces = createPlanetForces({width:512,height:256,elevation:new Float32Array(512*256).fill(300)})
  const v = view({zoom: 3})
  earth.render(v, forces)
  const base = pixel(v, 200, 150)
  forces.apply({kind: 'volcano', lon: 0, lat: 0, radiusDeg: 4, strength: 1})
  for (let i = 0; i < 30; i++) forces.step(1 / 30)
  const arrays = [forces.heightDelta, forces.wave, forces.heat, forces.windEast, forces.shake].map(a => a.slice())
  earth.render(v, forces)
  const lava = pixel(v, 200, 150)
  expect(lava[0]).toBeGreaterThan(base[0] + 30)
  expect(lava[0]).toBeGreaterThan(lava[2] + 40)
  expect([forces.heightDelta, forces.wave, forces.heat, forces.windEast, forces.shake].map((a, i) => a.every((x, k) => x === arrays[i][k]))).toEqual([true, true, true, true, true])
  for (const k of ['uplift', 'tsunami', 'quake'] as const) {
    forces.apply({kind: k, lon: 0, lat: 0, radiusDeg: 6, strength: 1})
    for (let i = 0; i < 10; i++) forces.step(1 / 30)
    earth.render(v, forces)
    const p = pixel(v, 200, 150)
    expect(p.every(Number.isFinite)).toBe(true)
    expect(p[3]).toBe(255)
  }
  // A submerged heat source is quenched before visible incandescence.
  const deep=forcesOf()
  deep.apply({kind:'heat',lon:0,lat:0,radiusDeg:4,strength:2})
  expect(deep.sample(0,0).water).toBeGreaterThan(3000)
  expect(deep.sample(0,0).heat).toBeLessThan(.2)
})

test('tsunami slopes scatter grazing light in both directions without a uniform bright disc or a false glint', async () => {
  // Below the minimum interactive pixel budget. Never subtract two rasters of
  // different resolutions when the live quality controller changes its target.
  const width = 192, height = 144
  const {earth} = await setup({'day-1024.jpg': TEXTURES.sea}, [width, height])
  const water = forcesOf(), calm = forcesOf()
  const capture = (f: ReturnType<typeof forcesOf>, light: Partial<EarthView>) => {
    earth.render(view({width, height, zoom: 3, ...light}), f)
    const image = puts[puts.length - 1]
    expect([image.width, image.height]).toEqual([width, height])
    return image.data.slice()
  }
  water.apply({kind: 'tsunami', lon: 0, lat: 0, radiusDeg: 8, strength: 1})
  for (let i = 0; i < 20; i++) water.step(1 / 30)
  for (const [angle, lighting] of [[-55, true], [80, true], [0, false], [0, true]] as const) {
    const light: Partial<EarthView> = {lighting, sun: [angle, 0]}
    const before = capture(calm, light), after = capture(water, light)
    let changed = 0, brighter = 0, darker = 0, max = 0
    for (let i = 2; i < before.length; i += 4) {
      const d = after[i] - before[i]
      if (Math.abs(d) > 4) changed++
      if (d > 0) brighter++
      if (d < 0) darker++
      max = Math.max(max, Math.abs(d))
    }
    expect(brighter).toBeGreaterThan(50)
    expect(darker).toBeGreaterThan(50)
    // At grazing incidence the wave changes diffuse shading visibly. Facing
    // the sun, or using the unlit fill, these deep-water slopes are subtle.
    if (angle !== 0) expect(changed).toBeGreaterThan(50)
    else expect(changed).toBe(0)
    expect(max).toBeLessThan(12)
  }
})

test('thermal mode respects signed kelvin anomalies and material heat scales', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land}, [192,144])
  const v = view({width:192, height:144, latitude:20, mode:'thermal'})
  const width = 64, height = 32, n = width * height
  const dry = createPlanetForces({width, height, elevation:new Float32Array(n).fill(10)})
  const terrain = new Int16Array(1024 * 512).fill(10)
  function at(kelvin: number, heatScaleK = dry.heatScaleK) {
    const heat = new Float32Array(n).fill(kelvin / heatScaleK)
    earth.render(v, {...dry, heat, heatScaleK}, terrain)
    return pixel(v, 96, 72)
  }
  const cold = at(-3), base = at(0), warm = at(3)
  // At this latitude the blue channel drops as the temperature rises.
  expect(cold[2]).toBeGreaterThan(base[2])
  expect(warm[2]).toBeLessThan(base[2])
  expect(at(-3, dry.heatScaleK / 2)).toEqual(cold)
  expect(at(3, dry.heatScaleK / 2)).toEqual(warm)
})

test('thermal and relief modes draw their own palettes and keep the transparent background', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  const forces = forcesOf()
  const heightmap = new Int16Array(1024 * 512)
  for (let y = 0; y < 512; y++) for (let x = 0; x < 1024; x++) heightmap[y * 1024 + x] = y < 256 ? 2500 : -3000
  const relief = view({zoom: 1, mode: 'relief'})
  earth.render(relief, forces, heightmap)
  const high = pixel(relief, 200, 100), deep = pixel(relief, 200, 200)
  expect(deep[2]).toBeGreaterThan(deep[0] + 30)
  expect(high[0]).toBeGreaterThan(high[2])
  expect(pixel(relief, 2, 2)[3]).toBe(0)
  const thermal = view({zoom: 1, mode: 'thermal'})
  earth.render(thermal, forces, heightmap)
  const cold = pixel(thermal, 200, 40), warm = pixel(thermal, 200, 150)
  expect(warm[0]).toBeGreaterThan(cold[0])
  expect(pixel(thermal, 2, 2)[3]).toBe(0)
})

test('the graticule is drawn over the visible span only', async () => {
  const {earth, page} = await setup({'day-1024.jpg': TEXTURES.land})
  const forces = forcesOf()
  earth.render(view({zoom: 1, grid: false}), forces)
  expect(page.count('stroke')).toBe(0)
  earth.render(view({zoom: 1, grid: true}), forces)
  expect(page.count('stroke')).toBeGreaterThanOrEqual(1)
  const before = page.count('lineTo')
  earth.render(view({zoom: 14, grid: true, latitude: 89.9, longitude: 179.99}), forces)
  expect(page.count('lineTo') - before).toBeLessThan(6000)
  for (const projection of ['equal-earth', 'mercator'] as const) {
    page.calls.length = 0
    earth.render(view({zoom: 2, projection, grid: true, longitude: 179}), forces)
    expect(page.count('stroke')).toBeGreaterThanOrEqual(1)
  }
})

test('a settled view is redrawn finer once, and the page is asked to draw it', async () => {
  const {earth, changes} = await setup({'day-1024.jpg': TEXTURES.land}, [1600, 1200])
  const forces = forcesOf()
  const v = view({width: 1600, height: 1200, zoom: 2})
  earth.render(v, forces)
  const live = earth.raster()
  expect(live.quality).toBe('live')
  expect(live.width * live.height).toBeLessThan(130_000)
  earth.render(v, forces)
  expect(earth.raster().passes).toBe(1)
  const seen = changes()
  await wait(260)
  expect(changes()).toBe(seen + 1)
  earth.render(v, forces)
  const full = earth.raster()
  expect(full.quality).toBe('full')
  expect(full.passes).toBe(2)
  expect(full.width * full.height).toBeGreaterThan(live.width * live.height * 3)
  expect(full.width * full.height).toBeLessThanOrEqual(640_000 * 1.02)
  earth.render(v, forces)
  expect(earth.raster().passes).toBe(2)
  await wait(260)
  expect(changes()).toBe(seen + 1)
  // Moving again drops back to the live raster, and a moving view never refines.
  earth.render(view({width: 1600, height: 1200, zoom: 2, longitude: 3}), forces)
  expect(earth.raster().quality).toBe('live')
})

test('a small view is drawn at full quality at once', async () => {
  const {earth, changes} = await setup({'day-1024.jpg': TEXTURES.land}, [200, 200])
  earth.render(view({width: 200, height: 200, zoom: 1}), forcesOf())
  expect(earth.raster().quality).toBe('full')
  const seen = changes()
  await wait(260)
  expect(changes()).toBe(seen)
})

test('dispose stops everything: no drawing, no requests, no later notification', async () => {
  const {earth, page, changes} = await setup({'day-1024.jpg': TEXTURES.land}, [1600, 1200])
  const forces = forcesOf()
  const v = view({width: 1600, height: 1200, zoom: 2})
  earth.render(v, forces)
  const seen = changes()
  earth.dispose()
  earth.dispose()
  page.calls.length = 0
  earth.render(v, forces)
  expect(page.calls.length).toBe(0)
  expect(earth.stats()).toEqual({resolution: 0, loaded: 0, pending: 0})
  await wait(260)
  expect(changes()).toBe(seen)
})

test('invalid views draw nothing and do not throw', async () => {
  const {earth, page} = await setup({'day-1024.jpg': TEXTURES.land})
  const forces = forcesOf()
  earth.render(view({longitude: NaN}), forces)
  earth.render(view({zoom: Infinity}), forces)
  expect(puts.length).toBe(0)
  page.calls.length = 0
  earth.render(view({width: 0}), forces)
  earth.render(view({height: -1}), forces)
  expect(page.calls.length).toBe(0)
  const empty = fakePage(0, 0)
  const zero = createCanvasEarth(empty.canvas, () => {})!
  created.push(zero)
  zero.render(view(), forces)
  expect(empty.calls.length).toBe(0)
  // A broken sun falls back to a sun at the origin instead of poisoning the colours.
  earth.render(view({zoom: 1, lighting: true, sun: [NaN, 4] as unknown as [number, number]}), forces)
  expect(pixel(view({zoom: 1}), 200, 150).every(Number.isFinite)).toBe(true)
})

test('the pixel budget stays bounded however large the viewport is', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land}, [4000, 3000])
  const forces = forcesOf()
  const v = view({width: 4000, height: 3000, zoom: 4})
  earth.render(v, forces)
  expect(earth.raster().width * earth.raster().height).toBeLessThan(130_000)
  await wait(260)
  earth.render(v, forces)
  expect(earth.raster().width * earth.raster().height).toBeLessThanOrEqual(640_000 * 1.02)
  // The live budget follows the measured cost, never beyond the refined one.
  earth.render(view({width: 4000, height: 3000, zoom: 4, longitude: 10}), forces)
  const last = puts[puts.length - 1]
  expect(last.width * last.height).toBeGreaterThanOrEqual(30_000 * .95)
  expect(last.width * last.height).toBeLessThanOrEqual(640_000 * 1.02)
})

test('a still field gives the same picture at any animation time, and a quake shows as ground motion only', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  const forces = forcesOf()
  forces.apply({kind: 'quake', lon: 0, lat: 0, radiusDeg: 10, strength: 1})
  for (let i = 0; i < 15; i++) forces.step(1 / 30)
  earth.render(view({zoom: 3, time: 1}), forces)
  const a = puts[puts.length - 1].data.slice()
  const {earth: again} = await setup({'day-1024.jpg': TEXTURES.land})
  again.render(view({zoom: 3, time: 1234.5}), forces)
  const b = puts[puts.length - 1].data
  expect(b.length).toBe(a.length)
  let diff = 0
  for (let i = 0; i < a.length; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]))
  expect(diff).toBe(0)
  // The quake tilts the shaded ground (its rings are displacement), so the frame differs from a calm one.
  const {earth: calm} = await setup({'day-1024.jpg': TEXTURES.land})
  calm.render(view({zoom: 3, time: 1}), forcesOf())
  const c = puts[puts.length - 1].data
  let changed = 0
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - c[i]) > 2) changed++
  expect(changed).toBeGreaterThan(20)
})

// ── clouds: the archived image carried by the forces' surface transport ─────────────────────────────────────────────
// A cloud band from 30 °W to 10 °W between 10 °S and 30 °N over a plain sea (texel x is longitude, y latitude).
const CLOUDS: Texture = (x, y) => { const lon = -180 + (x + .5) * 360 / 1024, lat = 90 - (y + .5) * 180 / 512
  return lon > -30 && lon < -10 && lat > -10 && lat < 30 ? [250, 250, 250] : [0, 0, 0] }
const cloudy = (extra: Partial<EarthView> = {}) => view({zoom: 2, longitude: -20, latitude: 10, clouds: 1, ...extra})
const frame = () => puts[puts.length - 1].data.slice()
function differs(a: Uint8ClampedArray, b: Uint8ClampedArray, by = 2) {
  let n = 0
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > by || Math.abs(a[i + 2] - b[i + 2]) > by) n++
  return n
}

test('the cloud image is fetched only while clouds are on in the natural or night mode, and covers the sea', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.sea, 'clouds.jpg': CLOUDS})
  const forces = forcesOf()
  earth.render(view({zoom: 2, longitude: -20, latitude: 10}), forces)
  earth.render(cloudy({mode: 'relief'}), forces)
  earth.render(cloudy({mode: 'thermal'}), forces)
  expect(urls.filter(u => u.endsWith('clouds.jpg')).length).toBe(0)
  earth.render(cloudy(), forces)
  expect(urls.filter(u => u.endsWith('clouds.jpg')).length).toBe(1)
  await wait(20)
  expect(earth.stats().loaded).toBe(2)
  const v = cloudy()
  earth.render(v, forces)
  const inside = pixel(v, ...at(v, -20, 10) as [number, number]), outside = pixel(v, ...at(v, 10, 10) as [number, number])
  expect(luma(inside)).toBeGreaterThan(200)
  expect(dominant(outside)).toBe('blue')
  // Half the slider is half the cover; the projection carries the band to the same place on every map.
  earth.render(cloudy({clouds: .5}), forces)
  expect(luma(pixel(v, ...at(v, -20, 10) as [number, number]))).toBeLessThan(luma(inside) - 20)
  for (const projection of ['equal-earth', 'mercator'] as const) {
    const m = cloudy({projection})
    earth.render(m, forces)
    expect(luma(pixel(m, ...at(m, -20, 10) as [number, number]))).toBeGreaterThan(200)
    expect(dominant(pixel(m, ...at(m, 10, 10) as [number, number]))).toBe('blue')
  }
})

test('clouds follow the sun and the night, and cast a shadow on the lit side', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land, 'clouds.jpg': CLOUDS, 'night.jpg': TEXTURES.land})
  const forces = forcesOf()
  await (async () => { earth.render(cloudy(), forces); await wait(20) })()
  const day = cloudy({lighting: true, sun: [-20, 10]}), night = cloudy({lighting: true, sun: [160, -10]})
  earth.render(day, forces)
  const lit = luma(pixel(day, ...at(day, -20, 10) as [number, number]))
  earth.render(night, forces)
  const dark = luma(pixel(night, ...at(night, -20, 10) as [number, number]))
  expect(lit).toBeGreaterThan(180)
  expect(dark).toBeLessThan(40)
  // The shadow falls up to .9° from the cloud towards the sun (.0157 rad times the sun's tangential part): under a low sun
  // to the east clear ground just west of the band darkens, under a low sun to the west it does not.
  const shadowAt = async (sunLon: number) => {
    const v = cloudy({lighting: true, sun: [sunLon, 10], zoom: 4, longitude: -30.6})
    const p = at(v, -30.6, 10) as [number, number]
    earth.render(v, forces); await wait(200); earth.render(v, forces)
    const on = luma(pixel(v, ...p))
    earth.render({...v, clouds: 0}, forces); await wait(200); earth.render({...v, clouds: 0}, forces)
    return luma(pixel(v, ...p)) - on
  }
  expect(await shadowAt(40)).toBeGreaterThan(5)
  expect(Math.abs(await shadowAt(-100))).toBeLessThan(1)
})

test('a still advected field gives the same clouds at any time; moved air carries them; a reset restores them', async () => {
  // A small viewport is drawn at full quality at once, so every renderer computes the same raster size.
  const files = {'day-1024.jpg': TEXTURES.sea, 'clouds.jpg': CLOUDS}
  const cloudy = (extra: Partial<EarthView> = {}) => view({width: 160, height: 120, zoom: 1, longitude: -20, latitude: 10, clouds: 1, ...extra})
  const {earth} = await setup(files, [160, 120])
  earth.render(cloudy(), forcesOf())
  await wait(20)
  const calm = createAdvectedForces({material: 'ocean', width: 256, height: 128})
  earth.render(cloudy({time: 1}), calm)
  const base = frame()
  const forces = createAdvectedForces({material: 'ocean', width: 256, height: 128})
  forces.apply({kind: 'storm', lon: -20, lat: 10, radiusDeg: 8, strength: 1, spin: 1})
  for (let i = 0; i < 30; i++) forces.step(1 / 30)
  const transport = surfaceTransportOf(forces)!
  const rev = transport.revision
  earth.render(cloudy({time: 1}), forces)
  const moved = frame()
  expect(differs(base, moved)).toBeGreaterThan(50)
  // Pure time: a second renderer at another animation time, with the field untouched, draws the same pixels.
  const {earth: again} = await setup(files, [160, 120])
  again.render(cloudy(), forcesOf())
  await wait(20)
  again.render(cloudy({time: 98765}), forces)
  expect(differs(moved, frame(), 0)).toBe(0)
  expect(transport.revision).toBe(rev)
  // Same inputs and revisions: the cached raster is drawn, not recomputed.
  const n = puts.length
  again.render(cloudy({time: 5}), forces)
  expect(puts.length).toBe(n)
  forces.reset()
  again.render(cloudy({time: 5}), forces)
  expect(puts.length).toBe(n + 1)
  expect(differs(base, frame(), 0)).toBe(0)
})

test('a cloud image that cannot be fetched leaves the planet drawn without clouds and is not asked for every frame', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.sea, 'clouds.jpg': 'fail'})
  const forces = forcesOf()
  for (let i = 0; i < 10; i++) { earth.render(cloudy({longitude: -20 + i}), forces); await wait(1) }
  expect(urls.filter(u => u.endsWith('clouds.jpg')).length).toBe(1)
  expect(puts.length).toBe(10)
  const v = cloudy({longitude: -11})
  expect(dominant(pixel(v, ...at(v, -20, 10) as [number, number]))).toBe('blue')
})

test('a restored 2D context draws the cached frame again from memory, without new requests', async () => {
  install({'day-1024.jpg': TEXTURES.sea})
  const listeners: Record<string, () => void> = {}
  const page = fakePage(400, 300)
  ;(page.canvas as unknown as {addEventListener: unknown}).addEventListener = (name: string, f: () => void) => { listeners[name] = f }
  let changes = 0
  const earth = createCanvasEarth(page.canvas, () => { changes++ })!
  created.push(earth)
  await wait(20)
  const v = view()
  earth.render(v, forcesOf())
  const n = puts.length, seen = changes, requests = urls.length
  earth.render(v, forcesOf())
  expect(puts.length).toBe(n)
  listeners.contextrestored()
  expect(changes).toBe(seen + 1)
  earth.render(v, forcesOf())
  expect(puts.length).toBe(n + 1)
  expect(urls.length).toBe(requests)
})

// ── the modern water mask ───────────────────────────────────────────────────────────────────────────────────────────
/** A 2:1 R8 mask, 255 water west of the prime meridian, 0 land east of it (cell-centred, north row first). */
function westWater(width = 1024) {
  const height = width / 2, data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = x < width / 2 ? 255 : 0
  return {width, height, data}
}
const TURBID: Texture = () => [150, 120, 70]

test('a water mask decides the glint over turbid water and keeps it off blue-looking land', async () => {
  const {earth} = await setup({'day-1024.jpg': TURBID})
  const v = view({zoom: 3, lighting: true, sun: [0, 0]})
  const west = at(v, -1.5, 0) as [number, number], east = at(v, 1.5, 0) as [number, number]
  // Without a mask the brown estuary reads as land: no glint on either side.
  earth.render(v, undefined)
  const plainWest = pixel(v, ...west), plainEast = pixel(v, ...east)
  expect(Math.abs(luma(plainWest) - luma(plainEast))).toBeLessThan(3)
  const mask = westWater(), copy = mask.data.slice()
  earth.render(v, undefined, undefined, undefined, mask)
  const glint = pixel(v, ...west), dry = pixel(v, ...east)
  expect(luma(glint)).toBeGreaterThan(luma(plainWest) + 25)
  expect(dry).toEqual(plainEast)
  expect(mask.data).toEqual(copy)

  // Blue imagery that the mask calls land: no glint there, as without water.
  const blue = await setup({'day-1024.jpg': TEXTURES.sea})
  blue.earth.render(v, undefined)
  const seaGlint = pixel(v, ...east)
  blue.earth.render(v, undefined, undefined, undefined, mask)
  expect(luma(pixel(v, ...east))).toBeLessThan(luma(seaGlint) - 25)
  expect(luma(pixel(v, ...west))).toBeGreaterThan(luma(pixel(v, ...east)) + 25)
})

test('with a mask, sea level still floods low masked land and lays bare the masked sea', async () => {
  const {earth} = await setup({'day-1024.jpg': TURBID})
  const mask = westWater()
  const overview = new Int16Array(1024 * 512).fill(50)
  const v = view({zoom: 3})
  const east = at(v, 1.5, 0) as [number, number], west = at(v, -1.5, 0) as [number, number]
  earth.render(v, undefined, overview, undefined, mask)
  const land = pixel(v, ...east)
  earth.render(view({zoom: 3, seaLevel: 300}), undefined, overview, undefined, mask)
  const flooded = pixel(v, ...east)
  expect(land[0]).toBeGreaterThan(land[2] + 40)
  expect(flooded[2]).toBeGreaterThan(flooded[0] + 15)
  // The masked water west of the meridian at -200 m dries when the sea drops below it.
  const sea = new Int16Array(1024 * 512).fill(-200)
  earth.render(v, undefined, sea, undefined, mask)
  const water = pixel(v, ...west)
  earth.render(view({zoom: 3, seaLevel: -400}), undefined, sea, undefined, mask)
  expect(pixel(v, ...west)).not.toEqual(water)
  expect(pixel(v, ...west)[0]).toBeGreaterThan(pixel(v, ...west)[2])
})

test('the same mask draws from the cache, a new one draws again, a cleared one restores the colour path', async () => {
  const {earth} = await setup({'day-1024.jpg': TURBID})
  expect(earth.waterLimit?.()).toBe(2048)
  const v = view({zoom: 3, lighting: true, sun: [0, 0]})
  const west = at(v, -1.5, 0) as [number, number]
  earth.render(v, undefined)
  const plain = puts.length
  const plainWest = pixel(v, ...west)
  const mask = westWater()
  earth.render(v, undefined, undefined, undefined, mask)
  expect(puts.length).toBe(plain + 1)
  // Still: the same array, in a new wrapper too, reuses the raster.
  earth.render(v, undefined, undefined, undefined, {...mask})
  earth.render(v, undefined, undefined, undefined, mask)
  expect(puts.length).toBe(plain + 1)
  // A finer level of the same coverage: a new raster.
  earth.render(v, undefined, undefined, undefined, westWater(2048))
  expect(puts.length).toBe(plain + 2)
  earth.render(v, undefined)
  expect(puts.length).toBe(plain + 3)
  expect(pixel(v, ...west)).toEqual(plainWest)
  earth.dispose()
  expect(earth.waterLimit?.()).toBe(0)
})

test('a malformed water mask is refused once and the planet draws as without one', async () => {
  const {earth} = await setup({'day-1024.jpg': TURBID})
  const v = view({zoom: 3, lighting: true, sun: [0, 0]})
  const west = at(v, -1.5, 0) as [number, number]
  earth.render(v, undefined)
  const plain = pixel(v, ...west)
  const warnings: unknown[] = []
  const warn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')) }
  try {
    const bad = {width: 1024, height: 1024, data: new Uint8Array(1024 * 1024).fill(255)}
    for (let i = 0; i < 4; i++) earth.render({...v, longitude: i % 2 ? 0 : 1e-9}, undefined, undefined, undefined, bad)
    expect(warnings).toHaveLength(1)
    earth.render(v, undefined, undefined, undefined, bad)
    expect(pixel(v, ...west)).toEqual(plain)
  } finally { console.warn = warn }
})

// ── the page's hydro details: connectivity decides which ground the sea reaches, as in the WebGL renderer ────────────
type Box = [number, number, number, number]
function hydroWindow(bounds: Box, width: number, height: number, fill: (lon: number, lat: number) => [number, number]) {
  const heights = new Int16Array(width * height), spill = new Int16Array(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const lon = bounds[0] + (x + .5) * (bounds[2] - bounds[0]) / width, lat = bounds[3] - (y + .5) * (bounds[3] - bounds[1]) / height
    const [h, s] = fill(((lon + 180) % 360 + 360) % 360 - 180, lat)
    heights[y * width + x] = h; spill[y * width + x] = s
  }
  return {bounds, width, height, heights, spill}
}
const inBox = (lon: number, lat: number, [w, s, e, n]: Box) => lon > w && lon < e && lat > s && lat < n
// A Caspian (water, floor -40 m, spill +60), a Qattara (dry, -100 m, spill +65), a low coast open at +5 m, the sea.
const CASPIAN: Box = [-2, .5, -.5, 2], QATTARA: Box = [.5, .5, 2, 2], COAST: Box = [.5, -2, 2, -.5]
const ground = (lon: number, lat: number): [number, number] => inBox(lon, lat, CASPIAN) ? [-40, 60]
  : inBox(lon, lat, QATTARA) ? [-100, 65] : inBox(lon, lat, COAST) ? [5, 5] : [-3000, -3000]
function basinScene() {
  const overview = new Int16Array(1024 * 512), mask = {width: 1024, height: 512, data: new Uint8Array(1024 * 512)}
  for (let y = 0; y < 512; y++) for (let x = 0; x < 1024; x++) {
    const lon = -180 + (x + .5) * 360 / 1024, lat = 90 - (y + .5) * 180 / 512, [h] = ground(lon, lat)
    overview[y * 1024 + x] = h
    mask.data[y * 1024 + x] = h <= -3000 || inBox(lon, lat, CASPIAN) ? 255 : 0
  }
  const details = {
    hydro: hydroWindow([-180, -90, 180, 90], 360, 180, () => [-3000, -3000]),
    regional: hydroWindow([-3, -3, 3, 3], 120, 120, ground),
  }
  return {overview, mask, details}
}
const blueness = ([r, g, b]: number[]) => b - (r + g) / 2

test('closed basins keep their water and dry depressions stay dry while the sea level moves, as with WebGL', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  const {overview, mask, details} = basinScene()
  const copies = [overview.slice(), mask.data.slice(), details.regional.heights.slice(), details.regional.spill.slice()]
  const v = (seaLevel = 0) => view({zoom: 3, seaLevel})
  const caspian = at(v(), -1.25, 1.25) as [number, number], qattara = at(v(), 1.25, 1.25) as [number, number], coast = at(v(), 1.25, -1.25) as [number, number]
  const look = (seaLevel: number, d?: typeof details) => {
    earth.render(v(seaLevel), undefined, overview, d, mask)
    return {caspian: pixel(v(), ...caspian), qattara: pixel(v(), ...qattara), coast: pixel(v(), ...coast)}
  }
  // At the datum nothing changes state: the details draw the same picture as the mask and the overview alone.
  const zero = look(0, details)
  expect(look(0)).toEqual(zero)
  expect(earth.hydroStats()).toEqual({overview: false, regional: false, basin: false, rejected: {}})
  // A glacial lowstand: the old preview lays the closed lake bare with the ocean; the connectivity keeps it.
  expect(look(-60).caspian).not.toEqual(zero.caspian)
  expect(look(-60, details).caspian).toEqual(zero.caspian)
  expect(earth.hydroStats()).toMatchObject({overview: true, regional: true, basin: false})
  // +10 m: the open coast floods, the depression below the datum stays dry.
  const ten = look(10, details)
  expect(ten.qattara).toEqual(zero.qattara)
  expect(blueness(ten.coast)).toBeGreaterThan(blueness(zero.coast) + 15)
  // +70 m passes the depression's spill level (+65): the sea pours in. The height-only preview never floods it.
  expect(look(70).qattara).toEqual(zero.qattara)
  const seventy = look(70, details)
  expect(blueness(seventy.qattara)).toBeGreaterThan(blueness(zero.qattara) + 15)
  expect(seventy.caspian).toEqual(zero.caspian)
  // Undo: back at the datum the picture is the first one, and no input was written.
  expect(look(0, details)).toEqual(zero)
  expect([overview, mask.data, details.regional.heights, details.regional.spill]).toEqual(copies)
})

test('authored basin levels flood and drain their zone only, switch with the levels and undo exactly', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  const {overview, mask, details} = basinScene()
  const v = view({zoom: 3})
  const caspian = at(v, -1.25, 1.25) as [number, number], qattara = at(v, 1.25, 1.25) as [number, number], coast = at(v, 1.25, -1.25) as [number, number]
  earth.render(v, undefined, overview, details, mask)
  const base = [pixel(v, ...caspian), pixel(v, ...qattara), pixel(v, ...coast)]
  const passes = () => earth.raster().passes
  const zones = new Uint8Array(12 * 12)
  for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) zones[y * 12 + x] = x < 6 ? 1 : 2   // west: zone 1, east: zone 2
  const basin = (levels: readonly [number, number]) => ({bounds: [-2.5, .25, 2.5, 2.25] as const, width: 12, height: 12, zones, levels})
  // Zone 2 (the dry depression) filled to -20 m; zone 1 (the lake) held at its own level.
  const filled = basin([-10, -20])
  earth.render(v, undefined, overview, {...details, basin: filled}, mask)
  const fill = [pixel(v, ...caspian), pixel(v, ...qattara), pixel(v, ...coast)]
  expect(blueness(fill[1])).toBeGreaterThan(blueness(base[1]) + 15)
  expect(fill[2]).toEqual(base[2])
  expect(earth.hydroStats().basin).toBe(true)
  // The same scenario again draws from the cache; moved levels draw again.
  const n = passes()
  earth.render(v, undefined, overview, {...details, basin: filled}, mask)
  expect(passes()).toBe(n)
  // The lake drained below its floor shows bare bed; the depression below its floor is plain ground again.
  earth.render(v, undefined, overview, {...details, basin: basin([-150, -150])}, mask)
  expect(passes()).toBe(n + 1)
  const drained = [pixel(v, ...caspian), pixel(v, ...qattara)]
  expect(drained[0][0]).toBeGreaterThan(drained[0][2] + 20)
  expect(drained[1]).toEqual(base[1])
  // A basin level is independent of the sea level, which still governs the open coast outside the zones.
  earth.render(view({zoom: 3, seaLevel: 10}), undefined, overview, {...details, basin: filled}, mask)
  expect(pixel(v, ...qattara)).toEqual(fill[1])
  expect(blueness(pixel(v, ...coast))).toBeGreaterThan(blueness(base[2]) + 15)
  // Undo: without the basin the first picture returns exactly.
  earth.render(v, undefined, overview, details, mask)
  expect([pixel(v, ...caspian), pixel(v, ...qattara), pixel(v, ...coast)]).toEqual(base)
  expect(earth.hydroStats().basin).toBe(false)
})

test('a 60″ window across the dateline decides the sea on both sides of it', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  // The overview calls everything closed; the window, 179°E … 179°W, is low ground open to the sea at +2 m.
  const details = {
    hydro: hydroWindow([-180, -90, 180, 90], 360, 180, () => [2, 500]),
    regional: hydroWindow([179, 54, 181, 56], 120, 120, () => [2, 2]),
  }
  const v = (seaLevel = 0) => view({zoom: 3, longitude: 180, latitude: 55, seaLevel})
  const points = [[179.5, 55], [-179.5, 55], [178.6, 55], [-178.6, 55]].map(([lon, lat]) => at(v(), lon, lat) as [number, number])
  earth.render(v(0), undefined, undefined, details)
  const dry = points.map(p => pixel(v(), ...p))
  earth.render(v(5), undefined, undefined, details)
  const wet = points.map(p => pixel(v(), ...p))
  expect(blueness(wet[0])).toBeGreaterThan(blueness(dry[0]) + 15)
  expect(blueness(wet[1])).toBeGreaterThan(blueness(dry[1]) + 15)
  expect(wet[2]).toEqual(dry[2])
  expect(wet[3]).toEqual(dry[3])
})

test('at the datum the solver still owns the shoreline when the hydro details call the ground closed', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land},[192,144])
  const v = view({width:192,height:144})
  const low = new Int16Array(1024 * 512).fill(11)
  const width=64, height=32, n=width*height, groundElevationM=new Float32Array(n).fill(10)
  const dry = createPlanetForces({width,height,elevation:groundElevationM})
  const flooded = {...dry,groundElevationM,water:new Float32Array(n).fill(2),wave:new Float32Array(n).fill(2),
    shoreline:{cells:new Float32Array(n).fill(1),count:n,revision:1}}
  const closed = {hydro: hydroWindow([-180, -90, 180, 90], 360, 180, () => [11, 500])}
  earth.render(v,flooded,low)
  const plain = pixel(v,96,72)
  earth.render(v,flooded,low,closed)
  expect(pixel(v,96,72)).toEqual(plain)
  earth.render(v,dry,low,closed)
  expect(pixel(v,96,72)).not.toEqual(plain)
})

test('refused hydro details draw as without them, and a disposed renderer holds none', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  const {overview, mask} = basinScene()
  const v = view({zoom: 3, seaLevel: -60})
  const caspian = at(v, -1.25, 1.25) as [number, number]
  earth.render(v, undefined, overview, undefined, mask)
  const plain = pixel(v, ...caspian)
  const warn = console.warn, warnings: unknown[] = []
  console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')) }
  try {
    const broken = {regional: {bounds: [-3, -3, 3, 3] as const, width: 120, height: 120, heights: new Int16Array(10), spill: new Int16Array(10)}}
    earth.render(v, undefined, overview, broken, mask)
    earth.render({...v, longitude: 1e-9}, undefined, overview, broken, mask)
    expect(pixel(v, ...caspian)).toEqual(plain)
    expect(warnings).toHaveLength(1)
    expect(earth.hydroStats().rejected.regional).toContain('width × height')
    // Not an object at all: ignored like no details.
    earth.render(v, undefined, overview, 7 as never, mask)
    expect(pixel(v, ...caspian)).toEqual(plain)
  } finally { console.warn = warn }
  earth.dispose()
  expect(earth.hydroStats()).toEqual({overview: false, regional: false, basin: false, rejected: {}})
})
