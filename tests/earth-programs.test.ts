import {afterEach, expect, test} from 'bun:test'
import {createPlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'
import {createEarth, type EarthView} from '../src/earth'

const COMPLETION = 0x91b1
const originalFetch = globalThis.fetch
const originalWarn = console.warn
afterEach(() => { globalThis.fetch = originalFetch; console.warn = originalWarn })

const view: EarthView = {
  width: 400, height: 300, longitude: 10, latitude: 20, zoom: 2, projection: 'orthographic', time: 1,
  sun: [0, 10], clouds: .5, atmosphere: true, mode: 'natural', seaLevel: 0, grid: true, lighting: true,
}

interface FakeProgram {id: number, sources: string[], done: boolean, deleted: boolean}

/**
 * WebGL 2 with KHR_parallel_shader_compile: a program completes only when the test says so, and every read that
 * would wait on the driver (link status, info log, uniforms or use before completion) is recorded.
 */
function parallelGl({fail = (_source: string): boolean => false} = {}) {
  const calls: string[] = []
  const blocking: string[] = []
  const programs: FakeProgram[] = []
  let serial = 0
  let lost = false
  const constants = new Map<string, number>()
  const constant = (key: string) => {
    if (!constants.has(key)) constants.set(key, 1000 + constants.size)
    return constants.get(key)!
  }
  const gl = new Proxy({}, {
    get(_target, key: string) {
      if (key === 'isContextLost') return () => lost
      if (key === 'getExtension') return (name: string) => name === 'KHR_parallel_shader_compile' ? {COMPLETION_STATUS_KHR: COMPLETION} : null
      if (key === 'getParameter') return (k: number) => k === constant('MAX_TEXTURE_SIZE') ? 16384 : 16
      if (key === 'createProgram') return () => {
        const p: FakeProgram = {id: programs.length, sources: [], done: false, deleted: false}
        programs.push(p)
        return p
      }
      if (key === 'createShader') return () => ({source: ''})
      if (key === 'shaderSource') return (shader: {source: string}, source: string) => { shader.source = source }
      if (key === 'attachShader') return (p: FakeProgram, shader: {source: string}) => { p.sources.push(shader.source) }
      if (key === 'getProgramParameter') return (p: FakeProgram, name: number) => {
        if (name === COMPLETION) return p.done
        // Reading the link status waits for the driver; afterwards the program is complete.
        if (!p.done) blocking.push(`link status #${p.id}`)
        p.done = true
        return !p.sources.some(fail)
      }
      if (key === 'getProgramInfoLog') return (p: FakeProgram) => `log #${p.id}`
      if (key === 'getUniformLocation') return (p: FakeProgram, name: string) => {
        if (!p.done) blocking.push(`uniform #${p.id}`)
        return {name}
      }
      if (key === 'useProgram') return (p: FakeProgram | null) => {
        if (p && !p.done) blocking.push(`use #${p.id}`)
        calls.push(`use #${p?.id}`)
      }
      if (key === 'deleteProgram') return (p: FakeProgram) => { p.deleted = true; calls.push('deleteProgram') }
      if (key.startsWith('create')) return () => ({id: ++serial})
      if (/^[A-Z0-9_]+$/.test(key)) return constant(key)
      return () => { calls.push(key) }
    },
  })
  const projection = (p: FakeProgram) =>
    (p.sources.some(s => s.includes('#define ORTHO 1')) ? 'orthographic' : p.sources.some(s => s.includes('mercator')) ? 'other' : 'other') +
    (p.sources.some(s => s.includes('#define DETAIL 1')) ? ':detail' : ':plain')
  return {
    gl, calls, blocking, programs, projection,
    finish(filter: (p: FakeProgram) => boolean = () => true) { for (const p of programs) if (filter(p)) p.done = true },
    lose() { lost = true },
    restore() { lost = false },
  }
}

function fakeCanvas(context: unknown) {
  const target = new EventTarget() as EventTarget & {width: number, height: number, getContext(kind: string): unknown}
  target.width = 800
  target.height = 600
  target.getContext = (kind: string) => kind === 'webgl2' ? context : null
  return target
}

function quiet() {
  globalThis.fetch = (() => new Promise<Response>(() => {})) as unknown as typeof fetch
}

const draws = (calls: string[]) => calls.filter(name => name === 'drawArrays').length

test('creation waits for the globe only; a map still compiling draws nothing, then asks for a frame', async () => {
  quiet()
  const fake = parallelGl()
  let changes = 0
  const earth = createEarth(fakeCanvas(fake.gl) as unknown as HTMLCanvasElement, () => { changes++ })!
  expect(earth).toBeDefined()
  // Three maps issued at once, detail variants; only the globe's link status was read before completion.
  expect(fake.programs).toHaveLength(3)
  expect(fake.programs.every(p => fake.projection(p).endsWith(':detail'))).toBe(true)
  const globe = fake.programs.find(p => fake.projection(p) === 'orthographic:detail')!
  expect(fake.blocking).toEqual([`link status #${globe.id}`])
  fake.blocking.length = 0

  const forces = createPlanetForces({width: 64, height: 32})
  earth.render(view, forces)
  expect(draws(fake.calls)).toBe(1)

  // Switching to a map the driver has not finished: a clear frame, no read that waits.
  fake.calls.length = 0
  earth.render({...view, projection: 'mercator'}, forces)
  expect(draws(fake.calls)).toBe(0)
  expect(fake.calls).toContain('clear')
  expect(fake.blocking).toEqual([])
  expect(changes).toBe(0)

  // Once the driver finishes, the gate asks for a frame on its own, and that frame draws Mercator.
  fake.finish()
  await Bun.sleep(60)
  expect(changes).toBeGreaterThanOrEqual(1)
  fake.calls.length = 0
  earth.render({...view, projection: 'mercator'}, forces)
  expect(draws(fake.calls)).toBe(1)
  expect(fake.blocking).toEqual([])
  earth.dispose()
})

test('finishPrograms makes the next frame draw (a capture never comes out empty)', () => {
  quiet()
  const fake = parallelGl()
  const earth = createEarth(fakeCanvas(fake.gl) as unknown as HTMLCanvasElement, () => {})!
  fake.finish(p => fake.projection(p).startsWith('orthographic'))
  const forces = createPlanetForces({width: 64, height: 32})
  earth.render(view, forces)
  fake.calls.length = 0
  earth.finishPrograms!()
  earth.render({...view, projection: 'equal-earth'}, forces)
  expect(draws(fake.calls)).toBe(1)
  earth.dispose()
})

test('the first frame of a map other than the globe waits for it, so it is not lost', () => {
  quiet()
  const fake = parallelGl()
  const earth = createEarth(fakeCanvas(fake.gl) as unknown as HTMLCanvasElement, () => {})!
  const forces = createPlanetForces({width: 64, height: 32})
  earth.render({...view, projection: 'mercator'}, forces)
  expect(draws(fake.calls)).toBe(1)
  earth.dispose()
})

test('a detail variant that fails degrades to the plain map in the background, warning once', async () => {
  quiet()
  const warnings: string[] = []
  console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')) }
  const fake = parallelGl({fail: source => source.includes('#define DETAIL 1') && !source.includes('#define ORTHO 1')})
  let changes = 0
  const earth = createEarth(fakeCanvas(fake.gl) as unknown as HTMLCanvasElement, () => { changes++ })!
  fake.finish()
  const forces = createPlanetForces({width: 64, height: 32})
  earth.render(view, forces)
  fake.blocking.length = 0
  fake.calls.length = 0
  earth.render({...view, projection: 'mercator'}, forces)
  // The failed detail variant starts the plain one, which the driver has not finished.
  expect(draws(fake.calls)).toBe(0)
  expect(fake.programs.filter(p => fake.projection(p) === 'other:plain')).toHaveLength(1)
  earth.render({...view, projection: 'mercator'}, forces)
  expect(warnings).toHaveLength(1)
  expect(warnings[0]).toContain('mercator (detail variant)')
  fake.finish()
  await Bun.sleep(60)
  expect(changes).toBeGreaterThanOrEqual(1)
  fake.calls.length = 0
  earth.render({...view, projection: 'mercator'}, forces)
  expect(draws(fake.calls)).toBe(1)
  expect(fake.blocking).toEqual([])
  expect(earth.detailStats!().supported).toBe(true)
  earth.dispose()
})

test('dispose deletes programs still in flight; loss forgets them and restoration compiles again', () => {
  quiet()
  const fake = parallelGl()
  const canvas = fakeCanvas(fake.gl)
  let changes = 0
  const earth = createEarth(canvas as unknown as HTMLCanvasElement, () => { changes++ })!
  fake.lose()
  canvas.dispatchEvent(new Event('webglcontextlost', {cancelable: true}))
  expect(fake.programs.some(p => p.deleted)).toBe(false)
  fake.restore()
  canvas.dispatchEvent(new Event('webglcontextrestored'))
  expect(changes).toBe(1)
  expect(fake.programs).toHaveLength(6)
  // The first frame after restoration waits for its map rather than showing an empty globe.
  const forces = createPlanetForces({width: 64, height: 32})
  fake.calls.length = 0
  earth.render(view, forces)
  expect(draws(fake.calls)).toBe(1)
  earth.dispose()
  expect(fake.programs.slice(3).every(p => p.deleted)).toBe(true)
})

test('deferCompile returns at once, draws nothing until the globe links, and reports a failed globe', async () => {
  quiet()
  const fake = parallelGl()
  let changes = 0
  const earth = createEarth(fakeCanvas(fake.gl) as unknown as HTMLCanvasElement, () => { changes++ }, {deferCompile: true})!
  expect(earth).toBeDefined()
  expect(fake.blocking).toEqual([])
  expect(earth.programStatus!()).toBe('compiling')
  const forces = createPlanetForces({width: 64, height: 32})
  earth.render(view, forces)
  expect(draws(fake.calls)).toBe(0)
  expect(fake.blocking).toEqual([])
  fake.finish()
  await Bun.sleep(60)
  expect(changes).toBeGreaterThanOrEqual(1)
  expect(earth.programStatus!()).toBe('ready')
  earth.render(view, forces)
  expect(draws(fake.calls)).toBe(1)
  expect(fake.blocking).toEqual([])
  earth.dispose()

  console.warn = () => {}
  const broken = parallelGl({fail: () => true})
  let told = 0
  const failing = createEarth(fakeCanvas(broken.gl) as unknown as HTMLCanvasElement, () => { told++ }, {deferCompile: true})!
  expect(failing).toBeDefined()
  broken.finish()
  await Bun.sleep(60)
  expect(told).toBeGreaterThanOrEqual(1)
  // The detail variant failed: the plain globe compiles next, and its failure is reported in turn.
  expect(failing.programStatus!()).toBe('compiling')
  const before = told
  broken.finish()
  await Bun.sleep(60)
  expect(told).toBeGreaterThan(before)
  expect(failing.programStatus!()).toBe('failed')
  failing.dispose()
  expect(broken.programs.every(p => p.deleted)).toBe(true)
})

test('without KHR_parallel_shader_compile deferCompile changes nothing: creation links the globe', () => {
  quiet()
  const fake = parallelGl()
  const gl = new Proxy(fake.gl, {get: (target, key) => key === 'getExtension' ? () => null : Reflect.get(target, key)})
  const earth = createEarth(fakeCanvas(gl) as unknown as HTMLCanvasElement, () => {}, {deferCompile: true})!
  expect(earth.programStatus!()).toBe('ready')
  earth.render(view, createPlanetForces({width: 64, height: 32}))
  expect(draws(fake.calls)).toBe(1)
  earth.dispose()
})
