import {afterEach, expect, test} from 'bun:test'
import {createPlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'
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
  expect(CANVAS_EARTH_LIMITS).toContain('clouds')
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

test('forces tint the surface: lava heats the ground, the sea shows waves, terrain change shades', async () => {
  const {earth} = await setup({'day-1024.jpg': TEXTURES.land})
  const forces = forcesOf()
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
  // At sea the wave field lightens crests: a tsunami changes the colour of an ocean raster.
  const {earth: ocean} = await setup({'day-1024.jpg': TEXTURES.sea})
  const water = forcesOf()
  const dead = view({zoom: 3})
  ocean.render(dead, water)
  const calm = puts[puts.length - 1].data.slice()
  water.apply({kind: 'tsunami', lon: 0, lat: 0, radiusDeg: 8, strength: 1})
  for (let i = 0; i < 20; i++) water.step(1 / 30)
  ocean.render(dead, water)
  const rough = puts[puts.length - 1].data
  let changed = 0
  for (let i = 0; i < rough.length; i += 4) if (Math.abs(rough[i + 2] - calm[i + 2]) > 4) changed++
  expect(changed).toBeGreaterThan(50)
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
