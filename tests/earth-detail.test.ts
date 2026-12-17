import {afterEach, expect, test} from 'bun:test'
import {createPlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'
import {createEarth, EARTH_INVERSES, type EarthDetails, type EarthView} from '../src/earth'
import {
  checkBounds, DETAIL_UNITS, FINE_MISSING_VALUE, fineTexels, HYDRO_NODATA, HYDRO_UNREACHED, interleaveHydro, oceanWet,
  reliefExaggeration, repeatSpacing, windowCell,
} from '../src/earthDetail'
import {earthDetailUniformNames} from '../src/earthDetailShader'
import {earthFragment} from '../src/earthShader'
import type {HydroWindow} from '../src/hydro'

const originalFetch = globalThis.fetch
const originalWarn = console.warn
afterEach(() => { globalThis.fetch = originalFetch; console.warn = originalWarn })

const view: EarthView = {
  width: 400, height: 300, longitude: 10, latitude: 20, zoom: 6, projection: 'orthographic', time: 1,
  sun: [0, 10], clouds: 0, atmosphere: true, mode: 'natural', seaLevel: 0, grid: false, lighting: true,
}

function fakeGl(options: {units?: number, maxTexture?: number, failDetailLink?: boolean} = {}) {
  const calls: Array<[string, unknown[]]> = []
  const sources = new Map<object, string>()
  const programs = new Map<object, object[]>()
  let lost = false, serial = 0
  const constants = new Map<string, number>()
  const constant = (key: string) => { if (!constants.has(key)) constants.set(key, 1000 + constants.size); return constants.get(key)! }
  const gl = new Proxy({}, {
    get(_target, key: string) {
      if (key === 'isContextLost') return () => lost
      if (key === 'getExtension') return () => null
      if (key === 'getParameter') return (k: number) => k === constant('MAX_TEXTURE_SIZE') ? options.maxTexture ?? 16384
        : k === constant('MAX_TEXTURE_IMAGE_UNITS') || k === constant('MAX_COMBINED_TEXTURE_IMAGE_UNITS') ? options.units ?? 16 : 0
      if (key === 'shaderSource') return (s: object, source: string) => { sources.set(s, source); calls.push([key, [s, source]]) }
      if (key === 'attachShader') return (p: object, s: object) => { programs.set(p, [...programs.get(p) ?? [], s]) }
      if (key === 'getProgramParameter') return (p: object) => !(options.failDetailLink && (programs.get(p) ?? []).some(s => sources.get(s)?.includes('#define DETAIL 1')))
      if (key === 'getShaderParameter') return () => true
      if (key === 'getProgramInfoLog') return () => 'fake link failure'
      if (key.startsWith('create')) return (...args: unknown[]) => { calls.push([key, args]); return {id: ++serial} }
      if (key === 'getUniformLocation') return (_p: unknown, name: string) => ({name})
      if (/^[A-Z0-9_]+$/.test(key)) return constant(key)
      return (...args: unknown[]) => { calls.push([key, args]) }
    },
  })
  return {gl, calls, sources, constant, lose() { lost = true }, restore() { lost = false }}
}

function fakeCanvas(context: unknown) {
  const target = new EventTarget() as EventTarget & {width: number, height: number, getContext(kind: string): unknown}
  target.width = 800
  target.height = 600
  target.getContext = (kind: string) => kind === 'webgl2' ? context : null
  return target
}

function quietFetch() {
  globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof fetch
}

function hydroWindow(bounds: [number, number, number, number], width: number, height: number, height0 = -100, spill0 = -100): HydroWindow {
  return {bounds, width, height, heights: new Int16Array(width * height).fill(height0), spill: new Int16Array(width * height).fill(spill0)}
}

function details(): Required<Pick<EarthDetails, 'hydro' | 'regional' | 'fine' | 'basin'>> {
  const fineValues = new Float32Array(64 * 32).fill(12.5)
  fineValues[5] = Number.NaN
  return {
    hydro: hydroWindow([-180, -90, 180, 90], 2160, 1080),
    regional: hydroWindow([170, -5, 190, 5], 1202, 602),
    fine: {bounds: [179, -1, 181, 0], width: 64, height: 32, values: fineValues},
    basin: {bounds: [10, 10, 12, 11], width: 8, height: 4, zones: new Uint8Array(32).fill(1), levels: [-20, 5]},
  }
}

const uploads = (calls: Array<[string, unknown[]]>) => calls.filter(([name]) => name === 'texSubImage2D' || name === 'texSubImage3D')

test('the detail variant declares its samplers and uniforms; the plain and probe variants do not', () => {
  for (const inverse of Object.values(EARTH_INVERSES)) {
    const source = earthFragment(inverse)
    expect(source).toContain('#define DETAIL 1')
    for (const name of earthDetailUniformNames) expect(source).toContain(name)
    for (const fn of ['Ground detailGround(', 'bool detailSlope(', 'int basinZone(', 'vec3 imageUV(', 'bool hydroAt(']) expect(source).toContain(fn)
    expect(earthFragment(inverse, {detail: false})).not.toContain('#define DETAIL 1')
    expect(earthFragment(inverse, {probe: true})).not.toContain('#define DETAIL 1')
  }
})

test('windows map cell centres exactly and wrap across the antimeridian', () => {
  // A 20°-wide window from 170°E to 190°E (= 170°W): the first cell centre, the dateline and the far side.
  const c = windowCell([170, -5, 190, 5], 1200, 600, 170 + 1 / 120, 5 - 1 / 120)
  expect(c.inside).toBe(true)
  expect(c.x).toBeCloseTo(.5, 9)
  expect(c.y).toBeCloseTo(.5, 9)
  const east = windowCell([170, -5, 190, 5], 1200, 600, -179.5, 0)
  expect(east.inside).toBe(true)
  expect(east.x).toBeCloseTo(630, 9)
  expect(windowCell([170, -5, 190, 5], 1200, 600, -169, 0).inside).toBe(false)
  expect(windowCell([170, -5, 190, 5], 1200, 600, 169.99, 0).inside).toBe(false)
  // The global overview: lon −180 is column 0's west edge, +180 wraps back to it.
  expect(windowCell([-180, -90, 180, 90], 2160, 1080, -180 + 1 / 12, 90 - 1 / 12).x).toBeCloseTo(.5, 9)
  expect(windowCell([-180, -90, 180, 90], 2160, 1080, 180, 0).x).toBeCloseTo(0, 9)
  expect(checkBounds([170, -5, 190, 5])).toBe('')
  expect(checkBounds([10, 5, 9, 6])).not.toBe('')
  expect(checkBounds([0, -91, 1, 0])).not.toBe('')
  expect(checkBounds([0, 0, 1, Number.NaN])).not.toBe('')
})

test('the ocean rule needs a connected neighbour cell and ground below the level', () => {
  // A closed depression (spill +54) stays dry at 0 m even 400 m below sea level, and floods once the level passes the sill.
  expect(oceanWet(-400, [54, 54, 54, 54], 0)).toBe(false)
  expect(oceanWet(-400, [54, 54, 54, 54], 54)).toBe(true)
  // Fine ground under the level near a connected cell is wet; far towards closed cells, or above the level, it is not.
  expect(oceanWet(-1, [-30, 80, 80, 80], 0, .1, .1)).toBe(true)
  expect(oceanWet(-1, [-30, 80, 80, 80], 0, .6, .6)).toBe(false)
  expect(oceanWet(-1, [-30, -30, 80, 80], 0, .5, .4)).toBe(true)
  expect(oceanWet(3, [-30, -30, -30, -30], 0)).toBe(false)
  // Missing and unreached spill never connect.
  expect(oceanWet(-10, [HYDRO_NODATA, HYDRO_UNREACHED, HYDRO_NODATA, HYDRO_UNREACHED], 100)).toBe(false)
  expect(reliefExaggeration(30)).toBe(1)
  expect(reliefExaggeration(39000)).toBe(7)
  expect(reliefExaggeration(1850)).toBeGreaterThan(reliefExaggeration(330))
})

test('the source spacing of an upsampled window is found from its repeats', () => {
  // 30 × 20 source cells repeated 3 × 2 into a 90 × 40 window; NaN cells do not count.
  const width = 90, height = 40, v = new Float32Array(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) v[y * width + x] = Math.floor(x / 3) * 7 + Math.floor(y / 2) * 1000
  v[0] = Number.NaN
  const r = repeatSpacing(v, width, height)
  expect(r.x).toBeCloseTo(89 / 29, 1)
  expect(r.y).toBeCloseTo(39 / 19, 1)
  const native = Float32Array.from({length: 100}, (_, i) => i * 1.5)
  expect(repeatSpacing(native, 10, 10)).toEqual({x: 1, y: 1})
})

test('window edges are handed to the shader relative to the view centre, computed in float64', () => {
  quietFetch()
  const {gl} = fakeGl()
  let box: Float32Array | undefined
  const proxy = new Proxy(gl as object, {get(target, key: string) {
    const v = (target as Record<string, unknown>)[key]
    if (key === 'uniform4fv') return (loc: {name: string}, data: Float32Array) => { if (loc.name === 'uBox') box = data.slice() }
    return v
  }})
  const earth = createEarth(fakeCanvas(proxy) as unknown as HTMLCanvasElement, () => {})!
  const fine = {bounds: [179.6, -17, 180.4, -16.5] as const, width: 64, height: 40, values: new Float32Array(64 * 40)}
  earth.render({...view, longitude: -179.95, latitude: -16.75}, createPlanetForces({width: 64, height: 32}), undefined, {fine})
  // Slot 2 (fine): west 179.6 is 0.45° west of −179.95 across the dateline; small numbers, exact in float32 to ~1e-8.
  expect(box![8]).toBeCloseTo(-.45, 6)
  expect(box![10]).toBeCloseTo(.35, 6)
  expect(box![9]).toBeCloseTo(-.25, 6)
  expect(box![11]).toBeCloseTo(.25, 6)
  earth.dispose()
})

test('texel copies leave the inputs untouched', () => {
  const w = hydroWindow([0, 0, 1, 1], 3, 2)
  w.heights.set([1, 2, 3, 4, 5, HYDRO_NODATA]); w.spill.set([7, 8, 9, 10, 11, HYDRO_UNREACHED])
  const h = w.heights.slice(), s = w.spill.slice()
  expect([...interleaveHydro(w)]).toEqual([1, 7, 2, 8, 3, 9, 4, 10, 5, 11, HYDRO_NODATA, HYDRO_UNREACHED])
  expect(w.heights).toEqual(h)
  expect(w.spill).toEqual(s)
  const f = Float32Array.of(1.25, Number.NaN, -10, Number.POSITIVE_INFINITY)
  const t = fineTexels(f)
  expect([...t]).toEqual([1.25, Math.fround(FINE_MISSING_VALUE), -10, Math.fround(FINE_MISSING_VALUE)])
  expect(Number.isNaN(f[1])).toBe(true)
})

test('details upload once per identity, never per frame, and are released when no longer given', () => {
  quietFetch()
  const {gl, calls, constant} = fakeGl()
  const earth = createEarth(fakeCanvas(gl) as unknown as HTMLCanvasElement, () => {})!
  const forces = createPlanetForces({width: 64, height: 32})
  const d = details()
  const before = {heights: d.regional.heights.slice(), fine: d.fine.values.slice(), zones: d.basin.zones.slice()}

  calls.length = 0
  earth.render(view, forces, undefined, d)
  // Hydro overview, regional window, fine DEM and basin zones: one upload each, as exact integer or 32-bit float texels.
  const first = uploads(calls).filter(([, args]) => args[2] === 0 && args[3] === 0 && typeof args[4] === 'number')
  const formats = first.map(([, args]) => args[6])
  expect(formats).toEqual([constant('RG_INTEGER'), constant('RG_INTEGER'), constant('RED'), constant('RED_INTEGER')])
  expect(calls.filter(([name, args]) => name === 'texStorage2D' && args[2] === constant('RG16I') && args[3] === 2160).length).toBe(1)
  expect(calls.filter(([name, args]) => name === 'texStorage2D' && args[2] === constant('R32F') && args[3] === 64).length).toBe(1)
  expect(earth.detailStats!().layers.regional).toEqual({width: 1202, height: 602, bytes: 1202 * 602 * 4})
  expect(earth.detailStats!().supported).toBe(true)
  const n = earth.detailStats!().uploads
  expect(n).toBe(4)
  // Samplers point at units 11–15 and the uniform arrays are set every frame (cheap), textures are not.
  expect(calls.some(([name, args]) => name === 'uniform1i' && (args[0] as {name: string}).name === 'uBasin' && args[1] === DETAIL_UNITS.basin)).toBe(true)

  for (let i = 0; i < 5; i++) {
    calls.length = 0
    earth.render({...view, seaLevel: i * 10}, forces, undefined, {...d})
    expect(uploads(calls).length).toBe(0)
    expect(calls.filter(([name]) => name === 'texStorage2D' || name === 'texImage2D').length).toBe(0)
    expect(calls.filter(([name]) => name === 'drawArrays').length).toBe(1)
  }
  expect(earth.detailStats!().uploads).toBe(n)

  // New basin levels with the same zones: no upload, only uniforms.
  calls.length = 0
  earth.render(view, forces, undefined, {...d, basin: {...d.basin, levels: [-40, 0]}})
  expect(uploads(calls).length).toBe(0)
  expect(calls.some(([name, args]) => name === 'uniform2fv' && (args[0] as {name: string}).name === 'uBasinLevels' && (args[1] as Float32Array)[0] === -40)).toBe(true)

  // A new fine window replaces only that texture; dropping the regional window frees it.
  calls.length = 0
  earth.render(view, forces, undefined, {hydro: d.hydro, fine: {...d.fine, values: d.fine.values.slice()}, basin: d.basin})
  expect(uploads(calls).length).toBe(1)
  expect(calls.filter(([name]) => name === 'deleteTexture').length).toBe(2)
  expect(earth.detailStats!().layers.regional).toBeUndefined()

  expect(d.regional.heights).toEqual(before.heights)
  expect(d.basin.zones).toEqual(before.zones)
  expect(Number.isNaN(d.fine.values[5])).toBe(true)
  expect(d.fine.values.slice(6)).toEqual(before.fine.slice(6))

  calls.length = 0
  earth.render(view, forces)
  expect(earth.detailStats!().bytes).toBe(0)
  earth.dispose()
})

test('fine imagery shares one array texture, uploads per canvas and keeps day and night apart', () => {
  quietFetch()
  const {gl, calls, constant} = fakeGl()
  const earth = createEarth(fakeCanvas(gl) as unknown as HTMLCanvasElement, () => {})!
  const forces = createPlanetForces({width: 64, height: 32})
  const day = {width: 1024, height: 768} as HTMLCanvasElement, night = {width: 512, height: 512} as HTMLCanvasElement
  calls.length = 0
  earth.render(view, forces, undefined, {day: {bounds: [175, -2, 191, 10], image: day}, night: {bounds: [176, 0, 180, 4], image: night}})
  expect(calls.filter(([name, args]) => name === 'texStorage3D' && args[2] === constant('RGBA8') && args[3] === 1024 && args[4] === 768 && args[5] === 2).length).toBe(1)
  const layers = calls.filter(([name]) => name === 'texSubImage3D').map(([, args]) => [args[4], args[10]])
  expect(layers).toEqual([[0, day], [1, night]])
  expect(calls.some(([name, args]) => name === 'pixelStorei' && args[0] === constant('UNPACK_PREMULTIPLY_ALPHA_WEBGL') && args[1] === true)).toBe(true)
  expect(earth.detailStats!().layers.night).toEqual({width: 512, height: 512, bytes: earth.detailStats!().layers.day!.bytes})
  calls.length = 0
  earth.render(view, forces, undefined, {day: {bounds: [175, -2, 191, 10], image: day}, night: {bounds: [176, 0, 180, 4], image: night}})
  expect(calls.filter(([name]) => name === 'texSubImage3D' || name === 'generateMipmap').length).toBe(0)
  earth.dispose()
})

test('malformed or oversized details are refused with a reason and nothing is uploaded', () => {
  quietFetch()
  const warnings: string[] = []
  console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')) }
  const {gl, calls} = fakeGl({maxTexture: 2048})
  const earth = createEarth(fakeCanvas(gl) as unknown as HTMLCanvasElement, () => {})!
  const forces = createPlanetForces({width: 64, height: 32})
  calls.length = 0
  const d = details()
  earth.render(view, forces, undefined, {
    hydro: d.hydro, // 2160 columns exceed this device's 2048
    regional: {...d.regional, heights: new Int16Array(3)},
    fine: {...d.fine, bounds: [5, 0, 4, 1]},
    basin: {...d.basin, zones: new Uint8Array(2)},
  })
  const stats = earth.detailStats!()
  expect(Object.keys(stats.rejected).sort()).toEqual(['basin', 'fine', 'hydro', 'regional'])
  expect(stats.rejected.hydro).toContain('MAX_TEXTURE_SIZE')
  expect(uploads(calls).length).toBe(0)
  expect(calls.filter(([name]) => name === 'drawArrays').length).toBe(1)
  // Warned once per reason, not every frame.
  earth.render(view, forces, undefined, {hydro: d.hydro})
  expect(warnings.filter(w => w.includes('hydro')).length).toBe(1)
  earth.dispose()
})

test('without 16 texture units, or if the detail variant fails to link, the plain shader draws', () => {
  quietFetch()
  const few = fakeGl({units: 8})
  const a = createEarth(fakeCanvas(few.gl) as unknown as HTMLCanvasElement, () => {})!
  expect([...few.sources.values()].some(s => s.includes('#define DETAIL 1'))).toBe(false)
  a.render(view, createPlanetForces({width: 64, height: 32}), undefined, details())
  expect(a.detailStats!().supported).toBe(false)
  expect(a.detailStats!().bytes).toBe(0)
  expect(uploads(few.calls).length).toBe(0)
  a.dispose()

  console.warn = () => {}
  const broken = fakeGl({failDetailLink: true})
  const b = createEarth(fakeCanvas(broken.gl) as unknown as HTMLCanvasElement, () => {})!
  expect(b).toBeDefined()
  // The globe's own program is checked at creation: the failed detail variant is deleted and the plain one linked.
  expect(broken.calls.some(([name]) => name === 'deleteProgram')).toBe(true)
  broken.calls.length = 0
  b.render(view, createPlanetForces({width: 64, height: 32}), undefined, details())
  expect(broken.calls.filter(([name]) => name === 'drawArrays').length).toBe(1)
  expect(b.detailStats!().layers).toEqual({})
  b.dispose()
})

test('a lost context drops the detail textures; the restored one uploads them again; dispose deletes them', () => {
  quietFetch()
  const {gl, calls, lose, restore} = fakeGl()
  const canvas = fakeCanvas(gl)
  const earth = createEarth(canvas as unknown as HTMLCanvasElement, () => {})!
  const forces = createPlanetForces({width: 64, height: 32})
  const d = details()
  earth.render(view, forces, undefined, d)
  lose()
  canvas.dispatchEvent(new Event('webglcontextlost', {cancelable: true}))
  calls.length = 0
  earth.render(view, forces, undefined, d)
  expect(calls.length).toBe(0)
  restore()
  canvas.dispatchEvent(new Event('webglcontextrestored'))
  earth.render(view, forces, undefined, d)
  expect(earth.detailStats!().uploads).toBe(4)
  const created = calls.filter(([name]) => name === 'createTexture').length
  calls.length = 0
  earth.dispose()
  // Every texture the restored context made is deleted: base images that loaded (none here), detail layers and stand-ins.
  expect(calls.filter(([name]) => name === 'deleteTexture').length).toBeGreaterThanOrEqual(4 + 4)
  expect(created).toBeGreaterThanOrEqual(4 + 4)
  calls.length = 0
  earth.render(view, forces, undefined, d)
  expect(calls.length).toBe(0)
})
