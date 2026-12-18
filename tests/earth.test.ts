import {afterEach, expect, test} from 'bun:test'
import {inverseUniforms} from '@dajiaohuang/orbcraft/gpu'
import {createAdvectedForces, createPlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'
import {createEarth, EARTH_INVERSES, gridStep, pixelsPerRadian, type EarthView} from '../src/earth'
import {earthFragment, earthUniformNames, earthVertex} from '../src/earthShader'
import {earthDetailShader} from '../src/earthDetailShader'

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

/** Every texture upload with the texture unit active at the time, its format and its data. */
function uploadsOf(gl: unknown, calls: Array<[string, unknown[]]>) {
  const k = gl as Record<string, number>
  const out: Array<{unit: number, call: string, internal?: number, format: number, data: unknown, width: number, height: number}> = []
  let unit = -1
  for (const [name, args] of calls) {
    if (name === 'activeTexture') unit = (args[0] as number) - k.TEXTURE0
    else if (name === 'texImage2D') out.push({unit, call: name, internal: args[2] as number, width: args[3] as number, height: args[4] as number, format: args[6] as number, data: args[8]})
    else if (name === 'texSubImage2D' && args.length === 9) out.push({unit, call: name, width: args[4] as number, height: args[5] as number, format: args[6] as number, data: args[8]})
  }
  return out
}

test('forces upload only the fields whose revision moved, height change and shake as one RG texture', () => {
  const urls = pendingFetch()
  const {gl, calls} = fakeGl()
  const k = gl as unknown as Record<string, number>
  const earth = createEarth(fakeCanvas(gl) as unknown as HTMLCanvasElement, () => {})!
  expect(earth).toBeDefined()
  expect(urls.some(u => u.endsWith('day-1024.jpg'))).toBe(true)
  expect(urls.some(u => u.endsWith('day-8192.jpg'))).toBe(false)
  const forces = createPlanetForces({width: 512, height: 256})
  const floats = () => uploadsOf(gl, calls).filter(u => u.data instanceof Float32Array)
  const n = 512 * 256

  earth.render(view, forces)
  // Ground (height change and shake, RG16F) on unit 4, sea surface on 5, wind on 6, heat on 7; unit 8 stays for water.
  const first = floats()
  expect(first.map(u => [u.unit, u.internal])).toEqual(expect.arrayContaining([
    [4, k.RG16F], [5, k.RGBA16F], [6, k.RGBA16F], [7, k.R16F],
  ]))
  expect(first).toHaveLength(4)
  expect(first.find(u => u.unit === 4)!.format).toBe(k.RG)
  expect((first.find(u => u.unit === 4)!.data as Float32Array).length).toBe(n * 2)
  expect(first.some(u => u.unit === 8)).toBe(false)
  expect(calls.filter(([name]) => name === 'drawArrays').length).toBe(1)
  // Every sampler names its own unit, and no two share one.
  const samplers = calls.filter(([name, args]) => name === 'uniform1i' && typeof (args[0] as {name?: string})?.name === 'string'
    && /^u(Day|Night|Cloud|Elevation|Ground|Wave|Wind|Heat|Water|TileAtlas|TileIndex)$/.test((args[0] as {name: string}).name))
  const unitOf = Object.fromEntries(samplers.map(([, args]) => [(args[0] as {name: string}).name, args[1] as number]))
  expect(unitOf).toEqual({uDay: 0, uNight: 1, uCloud: 2, uElevation: 3, uGround: 4, uWave: 5, uWind: 6, uHeat: 7, uWater: 8, uTileAtlas: 9, uTileIndex: 10})

  calls.length = 0
  earth.render(view, forces)
  expect(floats().length).toBe(0)

  // A quake moves the shake revision alone: the ground texture is repacked with both fields interleaved.
  forces.apply({kind: 'quake', lon: 20, lat: 10, radiusDeg: 6, strength: 1})
  forces.step(1 / 30)
  calls.length = 0
  earth.render(view, forces)
  const ground = floats().filter(u => u.unit === 4)
  expect(ground).toHaveLength(1)
  expect(ground[0].call).toBe('texSubImage2D')
  const packed = ground[0].data as Float32Array
  let shaken = 0
  for (let i = 0; i < n; i++) {
    expect(packed[2 * i]).toBe(forces.heightDelta[i])
    expect(packed[2 * i + 1]).toBe(forces.shake[i])
    if (forces.shake[i] !== 0) shaken++
  }
  expect(shaken).toBeGreaterThan(0)

  forces.apply({kind: 'tsunami', lon: -150, lat: 0, radiusDeg: 3, strength: 1})
  forces.step(1 / 30)
  calls.length = 0
  earth.render(view, forces)
  const moved = floats().length
  expect(moved).toBeGreaterThan(0)
  expect(moved).toBeLessThanOrEqual(4)

  // A source overview uploads once as half floats; the caller's array is not written.
  const overview = new Int16Array(1024 * 512).fill(-4000)
  const copy = overview.slice()
  calls.length = 0
  earth.render(view, forces, overview)
  earth.render(view, forces, overview)
  expect(calls.filter(([name, args]) => name === 'texImage2D' && args[3] === 1024).length).toBe(1)
  expect(overview).toEqual(copy)

  // The last undo retires the worker and the four simulation textures together.
  calls.length = 0
  earth.render(view, undefined, overview)
  earth.render(view, undefined, overview)
  expect(calls.filter(([name]) => name === 'deleteTexture')).toHaveLength(4)
  expect(floats()).toHaveLength(0)
  earth.render(view, forces, overview)
  expect(floats()).toHaveLength(4)
  earth.dispose()
})

test('a water mask uploads once as mipmapped R8 on unit 8, follows a new array and is released when cleared', () => {
  pendingFetch()
  const {gl, calls} = fakeGl()
  const k = gl as unknown as Record<string, number>
  const earth = createEarth(fakeCanvas(gl) as unknown as HTMLCanvasElement, () => {})!
  expect(earth.waterLimit?.()).toBe(16384)
  const hasWater = () => calls.filter(([name, args]) => name === 'uniform1f' && (args[0] as {name?: string})?.name === 'uHasWater').map(([, a]) => a[1])
  const storage = () => calls.filter(([name, args]) => name === 'texStorage2D' && args[2] === k.R8)
  const bytes = () => uploadsOf(gl, calls).filter(u => u.data instanceof Uint8Array && u.unit === 8)

  // Without a mask the old path: no water texture, the flag off.
  earth.render(view, undefined)
  expect(storage()).toHaveLength(0)
  expect(hasWater()).toEqual([0])

  const data = new Uint8Array(1024 * 512)
  for (let i = 0; i < data.length; i++) data[i] = i % 1024 < 512 ? 255 : 0
  const copy = data.slice()
  calls.length = 0
  earth.render(view, undefined, undefined, undefined, {width: 1024, height: 512, data})
  expect(storage()).toHaveLength(1)
  expect(storage()[0][1]).toEqual([k.TEXTURE_2D, 11, k.R8, 1024, 512])
  expect(bytes()).toHaveLength(1)
  expect(bytes()[0].format).toBe(k.RED)
  expect(bytes()[0].data).toBe(data)
  expect(calls.some(([name]) => name === 'generateMipmap')).toBe(true)
  expect(calls.some(([name, args]) => name === 'texParameteri' && args[2] === k.LINEAR_MIPMAP_LINEAR)).toBe(true)
  expect(hasWater()).toEqual([1])
  expect(data).toEqual(copy)

  // Still: the same array again, even in a new wrapper, uploads nothing.
  calls.length = 0
  for (let i = 0; i < 5; i++) earth.render({...view, longitude: i}, undefined, undefined, undefined, {width: 1024, height: 512, data})
  expect(storage()).toHaveLength(0)
  expect(calls.filter(([name]) => name === 'deleteTexture')).toHaveLength(0)
  expect(hasWater()).toEqual([1, 1, 1, 1, 1])

  // A finer level replaces the coarser one: one mask is resident at a time.
  const finer = new Uint8Array(2048 * 1024).fill(128)
  calls.length = 0
  earth.render(view, undefined, undefined, undefined, {width: 2048, height: 1024, data: finer})
  expect(calls.filter(([name]) => name === 'deleteTexture')).toHaveLength(1)
  expect(storage()[0][1]).toEqual([k.TEXTURE_2D, 12, k.R8, 2048, 1024])

  // Cleared: released, back to the colour and ETOPO path.
  calls.length = 0
  earth.render(view, undefined)
  earth.render(view, undefined)
  expect(calls.filter(([name]) => name === 'deleteTexture')).toHaveLength(1)
  expect(hasWater()).toEqual([0, 0])
  earth.dispose()
  expect(earth.waterLimit?.()).toBe(0)
})

test('a malformed or oversized water mask is refused once and the frame draws as without one', () => {
  pendingFetch()
  const {gl, calls} = fakeGl()
  const earth = createEarth(fakeCanvas(gl) as unknown as HTMLCanvasElement, () => {})!
  const warnings: unknown[] = []
  const warn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')) }
  try {
    const bad = [
      {width: 1024, height: 1024, data: new Uint8Array(1024 * 1024)},
      {width: 1024, height: 512, data: new Uint8Array(1024 * 511)},
      {width: 256, height: 128, data: new Uint8Array(256 * 128)},
      {width: 16384, height: 8192, data: new Uint8Array(1)},
      {width: 1024, height: 512, data: new Float32Array(1024 * 512) as unknown as Uint8Array},
    ]
    for (const mask of bad) for (let i = 0; i < 3; i++) earth.render(view, undefined, undefined, undefined, mask)
    expect(calls.filter(([name, args]) => name === 'texStorage2D' && args[2] === (gl as unknown as Record<string, number>).R8)).toHaveLength(0)
    expect(warnings).toHaveLength(bad.length)
    expect(calls.filter(([name]) => name === 'drawArrays')).toHaveLength(bad.length * 3)
  } finally { console.warn = warn }
  earth.dispose()
})

test('a restored context uploads the water mask again on the next frame', () => {
  pendingFetch()
  const {gl, calls, lose, restore} = fakeGl()
  const canvas = fakeCanvas(gl)
  const earth = createEarth(canvas as unknown as HTMLCanvasElement, () => {})!
  const mask = {width: 512, height: 256, data: new Uint8Array(512 * 256).fill(255)}
  earth.render(view, undefined, undefined, undefined, mask)
  lose()
  canvas.dispatchEvent(new Event('webglcontextlost', {cancelable: true}))
  calls.length = 0
  earth.render(view, undefined, undefined, undefined, mask)
  expect(calls).toHaveLength(0)
  // The limit is kept while the context is away, so the page does not drop its level.
  expect(earth.waterLimit?.()).toBe(16384)
  restore()
  canvas.dispatchEvent(new Event('webglcontextrestored'))
  earth.render(view, undefined, undefined, undefined, mask)
  earth.render(view, undefined, undefined, undefined, mask)
  expect(calls.filter(([name, args]) => name === 'texStorage2D' && args[2] === (gl as unknown as Record<string, number>).R8)).toHaveLength(1)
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

test('the wind texture carries the air back-trace, re-uploaded when only the transport moves', () => {
  pendingFetch()
  const {gl, calls} = fakeGl()
  const earth = createEarth(fakeCanvas(gl) as unknown as HTMLCanvasElement, () => {})!
  // The sea surface is also four channels per force cell (wave, foam, east and north slope), so the wind upload is the
  // one made while the wind unit (6) is active.
  const unitOf = (i: number) => {
    for (let k = i; k >= 0; k--) if (calls[k][0] === 'activeTexture') return (calls[k][1][0] as number) - (gl as unknown as Record<string, number>).TEXTURE0
    return -1
  }
  const wind = () => calls.filter(([name, args], i) => (name === 'texImage2D' || name === 'texSubImage2D') && args.at(-1) instanceof Float32Array
    && (args.at(-1) as Float32Array).length === 512 * 256 * 4 && unitOf(i) === 6)
  // A plain field: four channels, the back-trace zero.
  earth.render(view, createPlanetForces({width: 512, height: 256}))
  const plain = wind()
  expect(plain.length).toBe(1)
  expect(plain[0][1]).toContain((gl as unknown as Record<string, number>).RGBA16F)
  expect((plain[0][1].at(-1) as Float32Array).every(x => x === 0)).toBe(true)

  const forces = createAdvectedForces({width: 512, height: 256})
  forces.apply({kind: 'storm', lon: 10, lat: 20, radiusDeg: 8, strength: 1, spin: 1})
  for (let i = 0; i < 20; i++) forces.step(1 / 30)
  calls.length = 0
  earth.render(view, forces)
  const data = wind().at(-1)![1].at(-1) as Float32Array
  let back = 0
  for (let i = 0; i < 512 * 256; i++) if (data[i * 4 + 2] !== 0 || data[i * 4 + 3] !== 0) back++
  expect(back).toBeGreaterThan(0)
  expect(data[4 * 7 + 2]).toBe(forces.transport.east[7])
  // A still field: nothing is uploaded, and the frame does not depend on the animation clock.
  calls.length = 0
  earth.render({...view, time: 999}, forces)
  expect(wind().length).toBe(0)
  earth.dispose()
})

test('the base layers fit eleven samplers, so the five detail layers keep a 16-unit device', () => {
  for (const detail of [true, false]) {
    // The plain variant compiles the detail block out (#ifdef DETAIL).
    const full = earthFragment(EARTH_INVERSES.orthographic, {detail})
    expect(full.includes('#define DETAIL 1')).toBe(detail)
    const source = detail ? full : full.replace(earthDetailShader, '')
    const samplers = [...source.matchAll(/uniform\s+(?:(?:highp|mediump|lowp)\s+)?(sampler2D|sampler2DArray|usampler2D|isampler2D)\s+(\w+)/g)].map(m => m[2])
    expect(new Set(samplers).size).toBe(detail ? 16 : 11)
    expect(samplers).toContain('uWater')
    expect(samplers).not.toContain('uShake')
    expect(samplers).not.toContain('uDelta')
  }
  const source = earthFragment(EARTH_INVERSES.orthographic)
  // The slope reads height change and shake together: four ground taps, not eight.
  expect(source.match(/texture\(uGround,uv[+-]/g)).toHaveLength(4)
  // With a mask, it alone decides the static land; the colour test remains only for the unmasked path.
  expect(source).toContain('float land0=masked?1.-maskWater:')
})

test('the shader reads no clock, draws no storm or lava pattern, and moves clouds with the back-trace', () => {
  const source = earthFragment(EARTH_INVERSES.orthographic)
  for (const gone of ['uTime', 'uStorm', 'lavaGlow', 'sin(uTime']) expect(source).not.toContain(gone)
  expect(source).toContain('ocAdvectedRay(up,east,north,back)')
  expect(source).toContain('ocHotRock(heat)')
  expect(earthUniformNames as readonly string[]).not.toContain('uTime')
})
