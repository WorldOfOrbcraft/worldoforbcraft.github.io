import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createHydro, HYDRO_MAX_SPAN, type HydroWindow } from '../src/hydro';

const root = join(import.meta.dir, '../assets/hydro');
const WIDTH = 21600, HEIGHT = 10800, TILE = 432, NODATA = -32768, UNREACHED = 32767;
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const excess = manifest.build.spillPlane === 'excess';

/** The published package, read without the library: whichever way the spill plane is stored, the level in metres. */
const decoded = new Map<string, Int16Array>();
function raw(x: number, y: number) {
  const column = ((x % WIDTH) + WIDTH) % WIDTH, col = Math.floor(column / TILE), row = Math.floor(y / TILE), key = `${col}-${row}`;
  let planes = decoded.get(key);
  if (!planes) {
    const bytes = gunzipSync(readFileSync(join(root, `${key}.bin.gz`)));
    planes = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    decoded.set(key, planes);
  }
  const at = (y - row * TILE) * TILE + column - col * TILE, height = planes[at], stored = planes[TILE * TILE + at];
  return { height, spill: excess && stored !== NODATA && stored !== UNREACHED ? stored + height : stored };
}

function same(window: HydroWindow) {
  const x0 = Math.round((window.bounds[0] + 180) * 60), y0 = Math.round((90 - window.bounds[3]) * 60);
  expect(window.width).toBe(Math.round((window.bounds[2] - window.bounds[0]) * 60));
  expect(window.height).toBe(Math.round((window.bounds[3] - window.bounds[1]) * 60));
  let wrong = 0, below = 0;
  for (let y = 0; y < window.height; y++) for (let x = 0; x < window.width; x++) {
    const cell = raw(x0 + x, y0 + y), at = y * window.width + x;
    if (window.heights[at] !== cell.height || window.spill[at] !== cell.spill) wrong++;
    if (cell.spill !== UNREACHED && cell.spill < cell.height) below++;
  }
  expect(wrong).toBe(0);
  expect(below).toBe(0);
}

function shim(override?: (path: string, call: number) => Response | undefined) {
  const log: string[] = [];
  const fetchFile = (async (input: RequestInfo | URL, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    const path = String(input).replace(/^.*assets\/hydro\//, '');
    log.push(path);
    const early = override?.(path, log.filter(each => each === path).length);
    if (early) return early;
    const file = Bun.file(join(root, path));
    return await file.exists() ? new Response(await file.arrayBuffer()) : new Response('missing', { status: 404 });
  }) as typeof fetch;
  return { fetch: fetchFile, log };
}

const changed = () => {
  let count = 0, wake: (() => void) | undefined;
  return { onChange: () => { count++; wake?.(); wake = undefined; }, get count() { return count; }, next: () => new Promise<void>(resolve => { wake = resolve; }) };
};

const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

test('the overview loads from the published files and the first frame waits for no manifest', async () => {
  const server = shim(), seen = changed();
  const hydro = createHydro(seen.onChange, { fetch: server.fetch, retryDelayMs: 0 });
  expect(hydro.overview).toBeUndefined();
  expect(hydro.sample(10, 20)).toBeUndefined();
  await hydro.load();
  // The inlined fields already say how the files decode: the first request is the overview itself.
  expect(server.log[0]).toBe('overview.bin.gz');
  expect(seen.count).toBe(1);
  const overview = hydro.overview!;
  expect([overview.width, overview.height, overview.heights.length, overview.spill.length]).toEqual([2160, 1080, 2160 * 1080, 2160 * 1080]);
  expect(overview.bounds).toEqual([-180, -90, 180, 90]);
  for (let at = 0; at < overview.heights.length; at += 997) if (overview.spill[at] !== UNREACHED) expect(overview.spill[at]).toBeGreaterThanOrEqual(overview.heights[at]);
  expect(hydro.sample(86.925, 27.988)!.arcSeconds).toBe(600);
  await hydro.load();
  expect(server.log.filter(path => path === 'overview.bin.gz').length).toBe(1);
  hydro.dispose();
});

test('the inlined description matches the published manifest, whichever spill plane it uses', async () => {
  const server = shim(), seen = changed();
  const hydro = createHydro(seen.onChange, { fetch: server.fetch, retryDelayMs: 0 });
  await hydro.load();
  await settle();
  expect(server.log).toContain('manifest.json');
  const window = await hydro.window([86.5, 27.5, 87.5, 28.5], new AbortController().signal);
  same(window);
  expect(seen.count).toBe(1);
  hydro.dispose();
});

test('a changed package is noticed after load and no longer decoded', async () => {
  const live = { ...manifest, tilesPayloadSha256: '0'.repeat(64) };
  const server = shim(path => path === 'manifest.json' ? new Response(JSON.stringify(live)) : undefined), seen = changed();
  const hydro = createHydro(seen.onChange, { fetch: server.fetch, retryDelayMs: 0 });
  await hydro.load();
  await settle();
  expect(seen.count).toBe(2);
  expect(hydro.overview).toBeUndefined();
  expect(hydro.sample(10, 20)).toBeUndefined();
  await expect(hydro.window([10, 20, 11, 21], new AbortController().signal)).rejects.toThrow('changed');
  hydro.dispose();
});

test('an unreadable live manifest is not a change', async () => {
  const server = shim(path => path === 'manifest.json' ? new Response('gone', { status: 404 }) : undefined), seen = changed();
  const hydro = createHydro(seen.onChange, { fetch: server.fetch, retryDelayMs: 0 });
  await hydro.load();
  await settle();
  expect(hydro.overview).toBeDefined();
  expect((await hydro.window([10, 20, 11, 21], new AbortController().signal)).width).toBeGreaterThan(60);
  hydro.dispose();
});

test('request() makes the exact 60-arc-second cell sampleable, then calls onChange', async () => {
  const server = shim(), seen = changed();
  const hydro = createHydro(seen.onChange, { fetch: server.fetch, retryDelayMs: 0, verify: false });
  await hydro.load();
  const checks: Array<[string, number, number, number, number]> = [
    ['Everest', 86.925, 27.988, 8157, 8157],
    ['Dead Sea', 35.5, 31.5, -427, 64],
    ['Black Sea', 34, 43, -2197, 54],
    ['Caspian', 50.5, 41.5, -742, 54],
    ['North Pole', 0, 89.99, -4186, -4186],
    ['Mariana Trench', 142.2, 11.37, -9967, -9967],
  ];
  for (const [name, lon, lat, height, spill] of checks) {
    const wait = seen.next();
    hydro.request(lon, lat);
    await wait;
    expect(hydro.sample(lon, lat), name).toEqual({ height, spill, arcSeconds: 60 });
  }
  const tiles = server.log.filter(path => /^\d+-\d+\.bin\.gz$/.test(path)).length;
  const count = seen.count;
  hydro.request(86.925, 27.988);
  hydro.request(86.93, 27.99);
  await settle();
  expect(server.log.filter(path => /^\d+-\d+\.bin\.gz$/.test(path)).length).toBe(tiles);
  expect(seen.count).toBe(count);
  // The Bering Sea either side of the dateline, written both ways.
  hydro.request(179.995, 60);
  hydro.request(-179.995, 60);
  await settle(100);
  expect(hydro.sample(179.995, 60)!.height).toBe(raw(21599, 1800).height);
  expect(hydro.sample(-179.995, 60)!.height).toBe(raw(0, 1800).height);
  hydro.dispose();
});

test('windows are native cells, aligned outward with one cell around, across the dateline and at the pole', async () => {
  const hydro = createHydro(() => undefined, { fetch: shim().fetch, retryDelayMs: 0, verify: false });
  const signal = new AbortController().signal;
  const small = await hydro.window([86.9, 27.9, 87.0, 28.0], signal);
  // 6 cells of longitude 86.9..87.0, 6 of latitude, plus one around: 8 x 8, edges on the 1/60 degree grid.
  expect([small.width, small.height]).toEqual([8, 8]);
  expect(small.bounds[0]).toBeCloseTo(86.9 - 1 / 60, 9);
  expect(small.bounds[3]).toBeCloseTo(28.0 + 1 / 60, 9);
  same(small);

  const bering = await hydro.window([179.9, 59.9, 180.2, 60.1], signal);
  expect(bering.bounds[2]).toBeGreaterThan(180);
  expect(bering.bounds[0]).toBeGreaterThanOrEqual(-180);
  expect(bering.bounds[0]).toBeLessThan(180);
  same(bering);
  const moved = await hydro.window([-180.1, 59.9, -179.8, 60.1], signal);
  expect(moved.heights).toEqual(bering.heights);

  const pole = await hydro.window([-10, 64, 10, 91], signal);
  expect(pole.bounds[3]).toBe(90);
  same(pole);
  const south = await hydro.window([100, -90, 110, -80], signal);
  expect(south.bounds[1]).toBe(-90);
  same(south);
  hydro.dispose();
});

test('a window of the largest size reads every tile it touches, once, as exact source cells', async () => {
  const server = shim(), hydro = createHydro(() => undefined, { fetch: server.fetch, retryDelayMs: 0, verify: false });
  expect(HYDRO_MAX_SPAN).toBe(28);
  const window = await hydro.window([166, 50, 194, 78], new AbortController().signal);
  expect(window.width).toBe(28 * 60 + 2);
  expect(window.height).toBe(28 * 60 + 2);
  same(window);
  const tiles = server.log.filter(path => /^\d+-\d+\.bin\.gz$/.test(path));
  expect(new Set(tiles).size).toBe(tiles.length);
  expect(tiles.length).toBeLessThanOrEqual(30);
  const before = tiles.length;
  await hydro.window([170, 55, 190, 70], new AbortController().signal);
  expect(server.log.filter(path => /^\d+-\d+\.bin\.gz$/.test(path)).length).toBe(before);
  hydro.dispose();
});

test('requests are bounded: more than 28 degrees, bad bounds, or an aborted signal never reach the network', async () => {
  const server = shim(), hydro = createHydro(() => undefined, { fetch: server.fetch, retryDelayMs: 0, verify: false });
  const signal = new AbortController().signal;
  await expect(hydro.window([0, 0, 28.1, 10], signal)).rejects.toThrow(RangeError);
  await expect(hydro.window([0, 0, 10, 28.1], signal)).rejects.toThrow(RangeError);
  await expect(hydro.window([0, 0, 0, 10], signal)).rejects.toThrow(RangeError);
  await expect(hydro.window([0, 0, Number.NaN, 10], signal)).rejects.toThrow(RangeError);
  const stopped = new AbortController();
  stopped.abort(new Error('superseded'));
  await expect(hydro.window([10, 20, 11, 21], stopped.signal)).rejects.toThrow('superseded');
  expect(server.log.filter(path => path.endsWith('.bin.gz'))).toEqual([]);
  hydro.dispose();
});

test('an aborted window cancels its downloads', async () => {
  const signals: AbortSignal[] = [];
  const server = shim((path) => path.endsWith('.bin.gz') ? new Response(null, { status: 599 }) : undefined);
  const hanging = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).endsWith('.bin.gz')) return server.fetch(input, init);
    signals.push(init!.signal!);
    return new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }));
  }) as typeof fetch;
  const hydro = createHydro(() => undefined, { fetch: hanging, retryDelayMs: 0, verify: false });
  const controller = new AbortController();
  const pending = hydro.window([170, 55, 190, 70], controller.signal);
  await settle();
  expect(signals.length).toBeGreaterThan(0);
  controller.abort(new Error('moved on'));
  await expect(pending).rejects.toThrow('moved on');
  await settle();
  expect(signals.every(signal => signal.aborted)).toBe(true);
  hydro.dispose();
});

test('failures are retried inside a call, reported when they persist, and can be tried again', async () => {
  let overviewBroken = 3;
  const server = shim(path => path === 'overview.bin.gz' && overviewBroken-- > 0 ? new Response('busy', { status: 503 }) : undefined), seen = changed();
  const hydro = createHydro(seen.onChange, { fetch: server.fetch, retryDelayMs: 0, verify: false });
  await expect(hydro.load()).rejects.toThrow('503');
  expect(server.log.filter(path => path === 'overview.bin.gz').length).toBe(3);
  expect(seen.count).toBe(0);
  expect(hydro.overview).toBeUndefined();
  await hydro.load();
  expect(seen.count).toBe(1);
  expect(hydro.overview).toBeDefined();
  hydro.dispose();

  let single = 1;
  const flaky = shim(path => path.endsWith('.bin.gz') && path !== 'overview.bin.gz' && single-- > 0 ? new Response('busy', { status: 502 }) : undefined);
  const again = createHydro(() => undefined, { fetch: flaky.fetch, retryDelayMs: 0, verify: false });
  same(await again.window([86.9, 27.9, 87.0, 28.0], new AbortController().signal));
  again.dispose();
});

test('request() fails quietly, stays retryable, and onChange only follows data that arrived', async () => {
  let down = true;
  const server = shim(path => down && /^\d+-\d+\.bin\.gz$/.test(path) ? new Response('off', { status: 500 }) : undefined), seen = changed();
  const hydro = createHydro(seen.onChange, { fetch: server.fetch, retryDelayMs: 0, verify: false });
  await hydro.load();
  hydro.request(86.925, 27.988);
  hydro.request(0, 95);
  hydro.request(Number.NaN, 0);
  await settle(50);
  expect(seen.count).toBe(1);
  expect(hydro.sample(86.925, 27.988)!.arcSeconds).toBe(600);
  down = false;
  const wait = seen.next();
  hydro.request(86.925, 27.988);
  await wait;
  expect(hydro.sample(86.925, 27.988)).toEqual({ height: 8157, spill: 8157, arcSeconds: 60 });
  hydro.dispose();
});

test('dispose stops everything: later calls are refused and in-flight work is cancelled', async () => {
  const seen = changed();
  const hydro = createHydro(seen.onChange, { fetch: shim().fetch, retryDelayMs: 0, verify: false });
  await hydro.load();
  const pending = hydro.window([170, 55, 190, 70], new AbortController().signal);
  hydro.dispose();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await expect(hydro.load()).rejects.toMatchObject({ name: 'AbortError' });
  await expect(hydro.window([10, 20, 11, 21], new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' });
  const count = seen.count;
  hydro.request(10, 20);
  expect(hydro.sample(10, 20)).toBeUndefined();
  await settle();
  expect(seen.count).toBe(count);
  hydro.dispose();
});
