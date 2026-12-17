import {afterEach, expect, test} from 'bun:test'
import {createSurfaceTiles, surfaceTileShader} from '../src/surfaceTiles'

const originalFetch = globalThis.fetch
const originalBitmap = globalThis.createImageBitmap
afterEach(() => {
  globalThis.fetch = originalFetch
  globalThis.createImageBitmap = originalBitmap
})

function webgl(maxSize = 4096) {
  let serial = 0
  let active = 100
  const bound = new Map<number, object | null>()
  const unpack = new Map<number, number>([[4, 8], [5, 24], [6, 1], [7, 2], [8, 1], [9, 1], [10, 77]])
  const buffer = {}
  let currentBuffer: object | null = buffer
  const uploads: unknown[][] = []
  const deleted: object[] = []
  const gl = {
    TEXTURE0: 100, ACTIVE_TEXTURE: 101, TEXTURE_2D: 1, TEXTURE_BINDING_2D: 2, MAX_TEXTURE_SIZE: 3,
    UNPACK_ALIGNMENT: 4, UNPACK_ROW_LENGTH: 5, UNPACK_SKIP_PIXELS: 6, UNPACK_SKIP_ROWS: 7,
    UNPACK_FLIP_Y_WEBGL: 8, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 9, UNPACK_COLORSPACE_CONVERSION_WEBGL: 10,
    PIXEL_UNPACK_BUFFER: 11, PIXEL_UNPACK_BUFFER_BINDING: 12, NONE: 0,
    LINEAR: 13, NEAREST: 14, CLAMP_TO_EDGE: 15, TEXTURE_MIN_FILTER: 16, TEXTURE_MAG_FILTER: 17,
    TEXTURE_WRAP_S: 18, TEXTURE_WRAP_T: 19, RGBA8: 20, RGBA: 21, UNSIGNED_BYTE: 22,
    createTexture: () => ({id: ++serial}),
    deleteTexture: (t: object) => deleted.push(t),
    bindTexture: (_target: number, texture: object | null) => bound.set(active, texture),
    bindBuffer: (_target: number, value: object | null) => { currentBuffer = value },
    activeTexture: (value: number) => { active = value },
    pixelStorei: (key: number, value: number) => unpack.set(key, value),
    getParameter: (key: number) => {
      if (key === 101) return active
      if (key === 2) return bound.get(active) ?? null
      if (key === 3) return maxSize
      if (key === 12) return currentBuffer
      return unpack.get(key)
    },
    texParameteri() {},
    texImage2D(...args: unknown[]) { uploads.push(args) },
    texSubImage2D(...args: unknown[]) { uploads.push(args) },
  }
  return {gl, bindable: gl as unknown as WebGL2RenderingContext, uploads, unpack, buffer, bound, deleted}
}

function fixture(deferDecode = false) {
  const requests: Array<{url: string, signal?: AbortSignal | null, finish(status?: number): void}> = []
  const manifest = {width: 16384, height: 8192, columns: 32, rows: 16, tileSize: 512}
  globalThis.fetch = ((input: string, options?: RequestInit) => {
    if (input.endsWith('/manifest.json')) return Promise.resolve(Response.json(manifest))
    return new Promise<Response>(resolve => requests.push({
      url: input, signal: options?.signal,
      finish(status = 200) { resolve(new Response('mock jpeg', {status})) },
    }))
  }) as typeof fetch
  let closed = 0
  let finishDecode: (() => void) | undefined
  globalThis.createImageBitmap = (() => {
    const bitmap = {width: 512, height: 512, close() { closed++ }} as ImageBitmap
    if (!deferDecode) return Promise.resolve(bitmap)
    return new Promise<ImageBitmap>(resolve => { finishDecode = () => resolve(bitmap) })
  }) as typeof createImageBitmap
  return {requests, closed: () => closed, finishDecode: () => finishDecode?.()}
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const key = (url: string) => url.split('/').at(-1)!.slice(0, -4).split('-').map(Number)

test('loads only at detail zoom, starting with the view centre on both sides of the antimeridian', async () => {
  const mock = fixture()
  const surface = createSurfaceTiles(webgl().bindable, () => {})
  try {
    surface.update(179.9, 1.5, 550, 1000, 650)
    await surface.initialize()
    expect(mock.requests).toHaveLength(0)
    expect(surface.stats()).toEqual({width: 16384, total: 512, loaded: 0, pending: 0})
    surface.update(179.9, 1.5, 1400, 1000, 650)
    expect(surface.stats().pending).toBe(4)
    const columns = mock.requests.map(r => key(r.url)[0])
    expect(columns.slice(0, 2).sort((a, b) => a - b)).toEqual([0, 31])
    mock.requests[0].finish()
    await settle()
    expect(surface.stats().loaded).toBe(1)
    expect(surface.stats().pending).toBe(4)
  } finally {
    surface.dispose()
  }
})

test('polar panning prioritizes near-pole rows and ignores out-of-view responses', async () => {
  const mock = fixture()
  const surface = createSurfaceTiles(webgl().bindable, () => {})
  try {
    await surface.initialize()
    surface.update(130, 89, 3000, 500, 350)
    expect(mock.requests.every(r => key(r.url)[1] === 0)).toBe(true)
    const north = [...mock.requests]
    surface.update(-50, -89, 3000, 500, 350)
    north.forEach(r => r.finish())
    await settle()
    expect(surface.stats().loaded).toBe(0)
    expect(mock.requests.slice(4)).toHaveLength(4)
    expect(mock.requests.slice(4).every(r => key(r.url)[1] === 15)).toBe(true)
  } finally {
    surface.dispose()
  }
})

test('fallback and decoded tiles restore upload state while bind leaves only requested bindings', async () => {
  const mock = fixture()
  const {gl, bindable, unpack, buffer, bound, uploads} = webgl()
  const previous = {}
  gl.activeTexture(106)
  gl.bindTexture(1, previous)
  const before = new Map(unpack)
  const surface = createSurfaceTiles(bindable, () => {})
  try {
    expect(bound.get(106)).toBe(previous)
    surface.bind(2, 3)
    const fallback = bound.get(103)
    expect(gl.getParameter(101)).toBe(106)
    await surface.initialize()
    surface.update(50, 22, 2500, 700, 500)
    mock.requests[0].finish()
    await settle()
    expect(mock.closed()).toBe(1)
    expect(unpack).toEqual(before)
    expect(gl.getParameter(12)).toBe(buffer)
    expect(bound.get(106)).toBe(previous)
    expect(uploads.some(a => a[3] === 4096 && a[4] === 4096)).toBe(true)
    surface.bind(2, 3)
    expect(bound.get(103)).not.toBe(fallback)
    surface.update(50, 22, 150, 700, 500)
    surface.bind(2, 3)
    expect(bound.get(103)).toBe(fallback)
    expect(gl.getParameter(101)).toBe(106)
    expect(surfaceTileShader).toContain('vec3 sampleDetail(vec2 uv, vec3 baseColor)')
  } finally {
    surface.dispose()
  }
})

test('disposal aborts requests and closes late decoded bitmaps without uploading them', async () => {
  const mock = fixture(true)
  const {bindable, deleted, uploads} = webgl()
  const surface = createSurfaceTiles(bindable, () => {})
  await surface.initialize()
  surface.update(0, 0, 2500, 800, 480)
  mock.requests[0].finish()
  await settle()
  const before = uploads.length
  surface.dispose()
  surface.dispose()
  expect(deleted).toHaveLength(3)
  expect(mock.requests.every(request => request.signal?.aborted)).toBe(true)
  mock.finishDecode()
  await settle()
  expect(mock.closed()).toBe(1)
  expect(uploads).toHaveLength(before)
  expect(surface.stats().pending).toBe(0)
})

test('a failed tile leaves the shader fallback intact while the queue progresses', async () => {
  const mock = fixture()
  const surface = createSurfaceTiles(webgl().bindable, () => {})
  try {
    await surface.initialize()
    surface.update(0, 0, 1400, 1000, 650)
    mock.requests[0].finish(404)
    await settle()
    expect(surface.stats().loaded).toBe(0)
    expect(mock.requests).toHaveLength(5)
    expect(mock.requests[4].url).not.toBe(mock.requests[0].url)
  } finally {
    surface.dispose()
  }
})

test('a small atlas evicts out-of-view tiles and reuses their slots', async () => {
  const mock = fixture()
  const {bindable, uploads} = webgl(1024)
  const surface = createSurfaceTiles(bindable, () => {})
  try {
    await surface.initialize()
    surface.update(0, 0, 3000, 800, 600)
    expect(mock.requests).toHaveLength(4)
    mock.requests.slice(0, 4).forEach(r => r.finish())
    await settle()
    expect(surface.stats().loaded).toBe(4)

    surface.update(180, 0, 3000, 800, 600)
    expect(mock.requests).toHaveLength(8)
    const before = uploads.length
    mock.requests[4].finish()
    await settle()
    expect(surface.stats().loaded).toBe(4)
    const indexClears = uploads.slice(before).filter(args =>
      args.length === 9 && args[8] instanceof Uint8Array && args[8].every(value => value === 0))
    expect(indexClears).toHaveLength(1)
  } finally {
    surface.dispose()
  }
})
