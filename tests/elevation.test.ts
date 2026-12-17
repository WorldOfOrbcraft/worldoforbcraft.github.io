import {afterEach, expect, test} from 'bun:test'
import {loadOverview} from '../src/elevation'

const original = globalThis.fetch
afterEach(() => { globalThis.fetch = original })

test('preview reads only the pinned, area-averaged grid and never the old tile pyramid', async () => {
  const calls: string[] = []
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    calls.push(String(url))
    return new Response(await Bun.file(String(url)).arrayBuffer())
  }) as typeof fetch
  const h = await loadOverview(new AbortController().signal)
  expect(calls).toEqual(['assets/elevation/overview.i16'])
  expect(h).toHaveLength(1024 * 512)
  const at = (lon: number, lat: number) => h[Math.floor((90-lat)/180*512)*1024+Math.floor((lon+180)/360*1024)]
  expect(at(86, 33)).toBeGreaterThan(3000)
  expect(at(-150, 15)).toBeLessThan(-3000)
})

test('preview refuses a corrupt, truncated or oversize surface and reports transport errors', async () => {
  for (const size of [1048576, 5, 1048578]) {
    globalThis.fetch = (async () => new Response(new Uint8Array(size))) as typeof fetch
    await expect(loadOverview(new AbortController().signal)).rejects.toThrow()
  }
  globalThis.fetch = (async () => new Response(null, {status: 503})) as typeof fetch
  await expect(loadOverview(new AbortController().signal)).rejects.toThrow(/503/)
})

test('abort prevents a late preview publishing after the page closes', async () => {
  const ctrl = new AbortController()
  globalThis.fetch = (async (_:unknown, options?: RequestInit) => new Promise<Response>((_, reject) => {
    options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason))
  })) as typeof fetch
  const pending = loadOverview(ctrl.signal)
  ctrl.abort()
  await expect(pending).rejects.toMatchObject({name:'AbortError'})
})
