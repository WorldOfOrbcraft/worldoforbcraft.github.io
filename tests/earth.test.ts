import {afterEach, expect, test} from 'bun:test'
import {inverseUniforms} from '@dajiaohuang/orbcraft/gpu'
import {createPlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'
import {createEarth, EARTH_INVERSES, gridStep, pixelsPerRadian, type EarthView} from '../src/earth'
import {earthFragment, earthUniformNames, earthVertex} from '../src/earthShader'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const view: EarthView = {
  width: 400, height: 300, longitude: 10, latitude: 20, zoom: 2, projection: 'orthographic', time: 1,
  sun: [0, 10], clouds: .5, atmosphere: true, mode: 'natural', seaLevel: 0, grid: true, lighting: true,
}

// A WebGL 2 stand-in: every constant is a distinct number, every call is recorded, objects are plain tokens.
function fakeGl() {
  const calls: Array<[string, unknown[]]> = []
  let lost = false
  let serial = 0
  const constants = new Map<string, number>()
  const gl = new Proxy({}, {
    get(_target, key: string) {
      if (key === 'isContextLost') return () => lost
      if (key === 'getExtension') return () => null
      if (key === 'getParameter') return (k: number) => k === constants.get('MAX_TEXTURE_SIZE') ? 16384 : 0
      if (key === 'getProgramParameter' || key === 'getShaderParameter') return () => true
      if (key.startsWith('create')) return (...args: unknown[]) => { calls.push([key, args]); return {id: ++serial} }
      if (key === 'getUniformLocation') return (_p: unknown, name: string) => ({name})
      if (/^[A-Z0-9_]+$/.test(key)) {
        if (!constants.has(key)) constants.set(key, 1000 + constants.size)
        return constants.get(key)
      }
      return (...args: unknown[]) => { calls.push([key, args]) }
    },
  })
  return {gl, calls, lose() { lost = true }, restore() { lost = false }}
}

function fakeCanvas(context: unknown) {
  const target = new EventTarget() as EventTarget & {width: number, height: number, getContext(kind: string): unknown}
  target.width = 800
  target.height = 600
  target.getContext = (kind: string) => kind === 'webgl2' ? context : null
  return target
}

function pendingFetch() {
  const urls: string[] = []
  globalThis.fetch = ((input: string) => { urls.push(String(input)); return new Promise<Response>(() => {}) }) as typeof fetch
  return urls
}

test('each fragment carries its own inverse, and only the globe defines the limb', () => {
  for (const [id, inverse] of Object.entries(EARTH_INVERSES)) {
    const source = earthFragment(inverse)
    expect(source.startsWith('#version 300 es')).toBe(true)
    expect(source).toContain(inverse.glsl)
    expect(source).toContain('bool earthInverseDirection(')
    expect(source).toContain('vec3 sampleDetail(')
    expect(source.includes('#define ORTHO 1')).toBe(id === 'orthographic')
    expect(source).not.toContain('#define PROBE 1')
    // Array uniforms are looked up by their first element and declared with their capacity.
    for (const name of earthUniformNames) expect(source).toContain(name === 'ocCasters[0]' ? 'ocCasters[4]' : name)
  }
  expect(earthFragment(EARTH_INVERSES.mercator, {probe: true})).toContain('#define PROBE 1')
  expect(earthVertex).toContain('gl_VertexID')
})

test('the orthographic radius is the inverse of the uniform scale Orbcraft gives the shader', () => {
  for (const zoom of [0, 1.5, 4, 9.25, 14]) {
    const u = inverseUniforms(EARTH_INVERSES.orthographic, {longitude: 0, latitude: 0, zoom}, view)
    expect(pixelsPerRadian({projection: 'orthographic', zoom, latitude: 0})).toBeCloseTo(1 / u.screen[2], 6)
    const m = inverseUniforms(EARTH_INVERSES.mercator, {longitude: 0, latitude: 0, zoom}, view)
    expect(pixelsPerRadian({projection: 'mercator', zoom, latitude: 0})).toBeCloseTo(1 / m.screen[2], 6)
  }
  // Mercator magnifies by sec φ; the zoom is clamped to Orbcraft's 0 … 14 as createProjection clamps it.
  expect(pixelsPerRadian({projection: 'mercator', zoom: 3, latitude: 60})).toBeCloseTo(2 * pixelsPerRadian({projection: 'mercator', zoom: 3, latitude: 0}), 6)
  expect(pixelsPerRadian({projection: 'equal-earth', zoom: 20, latitude: 0})).toBe(pixelsPerRadian({projection: 'equal-earth', zoom: 14, latitude: 0}))
})

test('graticule steps get finer as the view magnifies and stay readable', () => {
  let previous = Infinity
  for (const ppr of [80, 200, 600, 2000, 8000, 40000, 200000]) {
    const step = gridStep(ppr)
    expect(step).toBeLessThanOrEqual(previous)
    if (step < 30) expect(step * ppr * Math.PI / 180).toBeGreaterThanOrEqual(70)
    previous = step
  }
  expect(gridStep(1)).toBe(30)
})

test('no WebGL 2 means no renderer', () => {
  pendingFetch()
  expect(createEarth(fakeCanvas(null) as unknown as HTMLCanvasElement, () => {})).toBeUndefined()
})

test('forces upload only the fields whose revision moved', () => {
  const urls = pendingFetch()
  const {gl, calls} = fakeGl()
  const earth = createEarth(fakeCanvas(gl) as unknown as HTMLCanvasElement, () => {})!
  expect(earth).toBeDefined()
  expect(urls.some(u => u.endsWith('day-1024.jpg'))).toBe(true)
  expect(urls.some(u => u.endsWith('day-8192.jpg'))).toBe(false)
  const forces = createPlanetForces({width: 512, height: 256})
  const floatUploads = () => calls.filter(([name, args]) => (name === 'texImage2D' || name === 'texSubImage2D') && args.at(-1) instanceof Float32Array)

  earth.render(view, forces)
  expect(floatUploads().length).toBe(5) // terrain, wave, heat, shake and the interleaved wind
  expect(calls.filter(([name]) => name === 'drawArrays').length).toBe(1)

  calls.length = 0
  earth.render(view, forces)
  expect(floatUploads().length).toBe(0)

  forces.apply({kind: 'tsunami', lon: -150, lat: 0, radiusDeg: 3, strength: 1})
  forces.step(1 / 30)
  calls.length = 0
  earth.render(view, forces)
  const moved = floatUploads().length
  expect(moved).toBeGreaterThan(0)
  expect(moved).toBeLessThan(5)

  // A source overview uploads once as half floats; the caller's array is not written.
  const overview = new Int16Array(1024 * 512).fill(-4000)
  const copy = overview.slice()
  calls.length = 0
  earth.render(view, forces, overview)
  earth.render(view, forces, overview)
  expect(calls.filter(([name, args]) => name === 'texImage2D' && args[3] === 1024).length).toBe(1)
  expect(overview).toEqual(copy)
  earth.dispose()
})

test('a lost context draws nothing, and a restored one rebuilds and notifies', () => {
  pendingFetch()
  const {gl, calls, lose, restore} = fakeGl()
  const canvas = fakeCanvas(gl)
  let changes = 0
  const earth = createEarth(canvas as unknown as HTMLCanvasElement, () => { changes++ })!
  const forces = createPlanetForces({width: 512, height: 256})
  lose()
  const lostEvent = new Event('webglcontextlost', {cancelable: true})
  canvas.dispatchEvent(lostEvent)
  expect(lostEvent.defaultPrevented).toBe(true)
  calls.length = 0
  earth.render(view, forces)
  expect(calls.length).toBe(0)
  expect(earth.stats()).toEqual({resolution: 0, loaded: 0, pending: 0})

  restore()
  canvas.dispatchEvent(new Event('webglcontextrestored'))
  expect(changes).toBe(1)
  earth.render(view, forces)
  expect(calls.filter(([name]) => name === 'drawArrays').length).toBe(1)
  expect(calls.filter(([name]) => name === 'linkProgram').length).toBe(3)

  calls.length = 0
  earth.dispose()
  expect(calls.some(([name]) => name === 'deleteProgram')).toBe(true)
  earth.render(view, forces)
  expect(calls.some(([name]) => name === 'drawArrays')).toBe(false)
})

test('a failed image is not requested again by every frame', async () => {
  const urls: string[] = []
  globalThis.fetch = ((input: string) => { urls.push(String(input)); return Promise.reject(new TypeError('offline')) }) as typeof fetch
  const {gl, calls} = fakeGl()
  const earth = createEarth(fakeCanvas(gl) as unknown as HTMLCanvasElement, () => {})!
  const forces = createPlanetForces({width: 512, height: 256})
  for (let i = 0; i < 20; i++) {
    earth.render({...view, zoom: 6}, forces)
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  expect(urls.filter(u => u.endsWith('day-1024.jpg')).length).toBe(1)
  expect(urls.some(u => u.endsWith('day-8192.jpg'))).toBe(false)
  // Missing imagery still draws: the stand-in ocean keeps every sampler complete.
  expect(calls.filter(([name]) => name === 'drawArrays').length).toBe(20)
  expect(earth.stats()).toEqual({resolution: 0, loaded: 0, pending: 0})
  earth.dispose()
})
