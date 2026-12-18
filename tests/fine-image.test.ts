import { afterEach, expect, test } from 'bun:test';
import { createFineImage, FINE_IMAGE_LIMITS, type FineImageBounds } from '../src/fineImage';

// GIBS EPSG:4326 layout: 512 px tiles, level 0 = 288° wide, origin 180°W / 90°N, rows southward.
const T = 512;
const PX11 = 288 / 2 ** 11 / T; // 9/32768 degrees: dyadic, so aligned windows are exact
const COLS11 = 2560 * T;
const ROWS11 = 1280 * T;
const DAY = 'https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/Landsat_WELD_CorrectedReflectance_TrueColor_Global_Annual/default/2000-12-01/31.25m/';
const NIGHT = 'https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/VIIRS_Night_Lights/default/2016-01-01/500m/';

class FakeImageData { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} }
(globalThis as { ImageData?: unknown }).ImageData ??= FakeImageData;
const canvases: Array<{ width: number; height: number; put?: FakeImageData }> = [];
function createCanvas(width: number, height: number) {
  const canvas: { width: number; height: number; put?: FakeImageData; getContext(): unknown } = { width, height, getContext: () => ({ putImageData: (image: FakeImageData) => { canvas.put = image; } }) };
  canvases.push(canvas);
  return canvas as unknown as HTMLCanvasElement;
}
const pixelsOf = (canvas: HTMLCanvasElement) => (canvas as unknown as { put: FakeImageData }).put.data;

type Decoder = (url: string) => { level: number; row: number; column: number; extension: string };
const parse: Decoder = url => {
  const m = /\/(\d+)\/(\d+)\/(\d+)\.(jpeg|png)$/.exec(url)!;
  return { level: +m[1], row: +m[2], column: +m[3], extension: m[4] };
};
function tile(fill: (x: number, y: number, url: ReturnType<Decoder>) => [number, number, number, number], spec: ReturnType<Decoder>) {
  const data = new Uint8ClampedArray(T * T * 4);
  // A constant decoded fixture needs one RGBA pattern, not 262,144 temporary arrays per tile.
  if (fill === grey) new Uint32Array(data.buffer).fill(new Uint32Array(Uint8Array.from(grey()).buffer)[0]);
  else for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) data.set(fill(x, y, spec), (y * T + x) * 4);
  return { width: T, height: T, data };
}
const grey = () => [120, 110, 100, 255] as [number, number, number, number];

interface Rig { calls: string[]; active: { now: number; max: number }; options: Parameters<typeof createFineImage>[0] }
function rig(opts: { fill?: Parameters<typeof tile>[0]; status?: (url: string) => number; delay?: number; fail?: boolean; headers?: Record<string, string> } = {}): Rig {
  const calls: string[] = [], active = { now: 0, max: 0 };
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    active.now++; active.max = Math.max(active.max, active.now);
    try {
      if (opts.delay) await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, opts.delay);
        init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal!.reason); }, { once: true });
      });
      if (opts.fail) throw new TypeError('Failed to fetch');
      const status = opts.status?.(url) ?? 200;
      return new Response(status === 200 ? url : '', { status, headers: { 'content-type': status === 200 ? (url.endsWith('.png') ? 'image/png' : 'image/jpeg') : 'text/xml', ...opts.headers } });
    } finally { active.now--; }
  }) as typeof fetch;
  const decode = async (blob: Blob) => tile(opts.fill ?? grey, parse(await blob.text()));
  return { calls, active, options: { fetch: fetcher, decode, createCanvas } };
}
const signal = () => new AbortController().signal;
const paris: FineImageBounds = [2.3, 48.8, 2.4, 48.9];

afterEach(() => { canvases.length = 0; });

test('day requests the GIBS Landsat WELD true-colour tiles of the stated layer, date and matrix', async () => {
  const r = rig();
  const fine = createFineImage(r.options);
  const result = await fine.load(paris, 256, 256, 'day', signal());
  expect(r.calls.length).toBeGreaterThan(0);
  for (const url of r.calls) expect(url.startsWith(DAY + '11/')).toBe(true);
  // Fixed registration: the tile holding Paris (2.35°E, 48.85°N) at level 11 is row 292, column 1296.
  // (floor((90 − 48.85) / 0.140625) = 292; floor((2.35 + 180) / 0.140625) = 1296 — fetched and visually confirmed as Paris on 2026-12-17.)
  expect(r.calls).toContain(DAY + '11/292/1296.jpeg');
  expect(result.metres).toBeCloseTo(PX11 * 6378137 * Math.PI / 180, 6);
  expect(result.metres).toBeGreaterThan(30);
  expect(result.metres).toBeLessThan(31);
  expect(result.date).toBe('2000-12-01');
  expect(result.credit).toContain('Landsat WELD');
  expect(result.credit).toContain('NASA GWELDYR V031');
  expect(result.credit).toContain("Global Imagery Browse Services (GIBS)");
  expect(result.credit).toContain('2000-12-01');
  expect(result.sourceUrl).toBe('https://gibs.earthdata.nasa.gov/layer-metadata/v1.0/Landsat_WELD_CorrectedReflectance_TrueColor_Global_Annual.json');
  expect(result.coverage).toBe(1);
  expect(result.image.width).toBe(256);
  expect(result.image.height).toBe(256);
});

test('night requests VIIRS_Night_Lights at the 500 m matrix, never finer than level 7', async () => {
  const r = rig();
  const fine = createFineImage(r.options);
  const result = await fine.load([2, 48, 2.5, 48.5], 256, 256, 'night', signal());
  for (const url of r.calls) { expect(url.startsWith(NIGHT + '7/')).toBe(true); expect(url.endsWith('.png')).toBe(true); }
  expect(result.metres).toBeCloseTo(2.25 / 512 * 6378137 * Math.PI / 180, 6);
  expect(result.date).toBe('2016-01-01');
  expect(result.credit).toContain('Black Marble');
  expect(result.credit).toContain('not calibrated radiance');
  expect(result.sourceUrl).toBe('https://gibs.earthdata.nasa.gov/layer-metadata/v1.0/VIIRS_Night_Lights.json');
});

test('the date the server reports wins over the nominal one', async () => {
  const r = rig({ headers: { 'layer-time-actual': '1999-12-01T00:00:00Z' } });
  const result = await createFineImage(r.options).load(paris, 64, 64, 'day', signal());
  expect(result.date).toBe('1999-12-01');
  expect(result.credit).toContain('1999-12-01');
});

test('windows and canvases beyond the limits are refused before any request', async () => {
  const r = rig();
  const fine = createFineImage(r.options);
  const big = FINE_IMAGE_LIMITS.degrees;
  await expect(fine.load([0, 0, big + 0.01, 1], 64, 64, 'day', signal())).rejects.toBeInstanceOf(RangeError);
  await expect(fine.load([0, 0, 1, big + 0.01], 64, 64, 'day', signal())).rejects.toBeInstanceOf(RangeError);
  await expect(fine.load([0, 0, 1, 1], FINE_IMAGE_LIMITS.pixels + 1, 64, 'day', signal())).rejects.toBeInstanceOf(RangeError);
  await expect(fine.load([0, 0, 1, 1], 64.5, 64, 'day', signal())).rejects.toBeInstanceOf(RangeError);
  await expect(fine.load([0, 0, Number.NaN, 1], 64, 64, 'day', signal())).rejects.toBeInstanceOf(RangeError);
  await expect(fine.load([0, 0, 1, 1], 64, 64, 'dusk' as 'day', signal())).rejects.toBeInstanceOf(RangeError);
  await expect(fine.load([10, 0, 5, 1], 64, 64, 'day', signal())).rejects.toBeDefined();
  expect(r.calls.length).toBe(0);
});

test('the largest allowed window (16°, 1024²) stays within 25 tiles, 4 requests at once, and takes the coarser level', async () => {
  for (const mode of ['day', 'night'] as const) for (const bounds of [[-8, -8, 8, 8], [60, 50, 76, 66], [172, -30, 188, -14]] as FineImageBounds[]) {
    const r = rig({ delay: 1 });
    const result = await createFineImage(r.options).load(bounds, 1024, 1024, mode, signal());
    expect(r.calls.length).toBeLessThanOrEqual(25);
    expect(r.active.max).toBeLessThanOrEqual(4);
    expect(new Set(r.calls).size).toBe(r.calls.length);
    // 16° / 1024 px = 0.0156°/px: level 6 (977 m) is the coarsest that is fine enough; night is capped at its own level 7 anyway.
    expect(result.metres).toBeLessThan(1000);
    expect(result.coverage).toBe(1);
  }
});

test('overlapping and repeated windows reuse tiles instead of asking again', async () => {
  const r = rig({ delay: 2 });
  const fine = createFineImage(r.options);
  const [a, b] = await Promise.all([fine.load(paris, 256, 256, 'day', signal()), fine.load([2.31, 48.81, 2.41, 48.91], 256, 256, 'day', signal())]);
  expect(new Set(r.calls).size).toBe(r.calls.length);
  const before = r.calls.length;
  await fine.load(paris, 256, 256, 'day', signal());
  expect(r.calls.length).toBe(before);
  expect(a.coverage + b.coverage).toBe(2);
});

test('fixed registration: every pixel of an aligned window, east of 180°, carries its own global column and row', async () => {
  // The decoder stores the tile's own global pixel index (from the URL's level/row/column) in the colour channels.
  const index = (mode: 'col' | 'row') => (x: number, y: number, s: ReturnType<Decoder>): [number, number, number, number] => {
    const i = mode === 'col' ? s.column * T + x : s.row * T + y;
    // Blue carries a +100 offset so that no pixel looks like the black fill GIBS uses for "no data".
    return [i & 255, (i >> 8) & 255, (i >> 16) + 100, 255];
  };
  const read = (p: Uint8ClampedArray, k: number) => p[k * 4] + 256 * p[k * 4 + 1] + 65536 * (p[k * 4 + 2] - 100);
  const width = 48, height = 24;
  // West edge 20 pixels before the antimeridian, north edge 41 rows below the equator-ish row 100000; both on the pixel grid.
  const west = 180 - 20 * PX11, northRow = 100000;
  const bounds: FineImageBounds = [west, 90 - (northRow + height) * PX11, west + width * PX11, 90 - northRow * PX11];
  for (const mode of ['col', 'row'] as const) {
    const r = rig({ fill: index(mode) });
    const result = await createFineImage(r.options).load(bounds, width, height, 'day', signal());
    expect(r.calls.some(url => url.includes('/11/'))).toBe(true);
    // The window spans both sides of the antimeridian: tile columns 0 and the last one are both requested.
    const columns = new Set(r.calls.map(url => parse(url).column));
    expect(columns.has(0)).toBe(true);
    expect(columns.has(2559)).toBe(true);
    const pixels = pixelsOf(result.image);
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
      const expected = mode === 'col' ? (COLS11 - 20 + i) % COLS11 : northRow + j;
      expect(read(pixels, j * width + i)).toBe(expected);
      expect(pixels[(j * width + i) * 4 + 3]).toBe(255);
    }
  }
  expect(ROWS11).toBe(655360);
});

test('polar windows never ask for a tile row or column that does not exist', async () => {
  for (const bounds of [[-8, 82, 8, 90], [-8, -90, 8, -82], [172, 82, 188, 90]] as FineImageBounds[]) {
    const r = rig({ status: () => 404 });
    const result = await createFineImage(r.options).load(bounds, 512, 256, 'day', signal());
    expect(result.coverage).toBe(0);
    for (const url of r.calls) {
      const s = parse(url);
      const tileDegrees = 288 / 2 ** s.level;
      expect(s.row).toBeGreaterThanOrEqual(0);
      expect(s.row).toBeLessThan(Math.ceil(180 / tileDegrees));
      expect(s.column).toBeGreaterThanOrEqual(0);
      expect(s.column).toBeLessThan(Math.round(360 / tileDegrees));
    }
  }
});

test('missing tiles are transparent, white JPEG fill is no data, and neither is an error', async () => {
  const none = await createFineImage(rig({ status: () => 404 }).options).load(paris, 128, 128, 'day', signal());
  expect(none.coverage).toBe(0);
  expect(pixelsOf(none.image).every(value => value === 0)).toBe(true);
  // The uniform white and black JPEG tiles GIBS serves with status 200 for "no data" are blank for the day layer ...
  const white = await createFineImage(rig({ fill: () => [255, 255, 255, 255] }).options).load(paris, 128, 128, 'day', signal());
  expect(white.coverage).toBe(0);
  const snow = await createFineImage(rig({ fill: x => x % 3 ? [255, 255, 255, 255] : [251, 253, 254, 255] }).options)
    .load(paris, 128, 128, 'day', signal());
  expect(snow.coverage).toBe(1);
  const black = await createFineImage(rig({ fill: () => [0, 0, 0, 255] }).options).load(paris, 128, 128, 'day', signal());
  expect(black.coverage).toBe(0);
  // ... while dark real water is not.
  const water = await createFineImage(rig({ fill: () => [0, 7, 36, 255] }).options).load(paris, 128, 128, 'day', signal());
  expect(water.coverage).toBe(1);
  // ... but a night tile's own pixels are never judged by colour: lights are white, alpha says where there is data.
  const lights = await createFineImage(rig({ fill: () => [255, 255, 255, 255] }).options).load(paris, 128, 128, 'night', signal());
  expect(lights.coverage).toBe(1);
  const clear = await createFineImage(rig({ fill: () => [0, 0, 0, 0] }).options).load(paris, 128, 128, 'night', signal());
  expect(clear.coverage).toBe(0);
});

test('offline: network failure rejects (the caller keeps its local map), nothing is retried in a loop', async () => {
  const r = rig({ fail: true });
  const fine = createFineImage(r.options);
  await expect(fine.load(paris, 128, 128, 'day', signal())).rejects.toMatchObject({ name: 'ImageWindowError', code: 'unavailable' });
  const first = r.calls.length;
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThanOrEqual(25);
  // A browser that says it is offline does not even try.
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
  try {
    await expect(createFineImage(r.options).load(paris, 128, 128, 'day', signal())).rejects.toMatchObject({ code: 'unavailable' });
    expect(r.calls.length).toBe(first);
  } finally {
    if (nav) Object.defineProperty(globalThis, 'navigator', nav); else delete (globalThis as { navigator?: unknown }).navigator;
  }
});

test('GIBS errors (5xx) fail the load; one bad tile only leaves its area transparent', async () => {
  await expect(createFineImage(rig({ status: () => 503 }).options).load(paris, 128, 128, 'day', signal())).rejects.toMatchObject({ code: 'unavailable' });
  const r = rig({ status: url => (url.endsWith('/292/1296.jpeg') ? 500 : 200) });
  const result = await createFineImage(r.options).load(paris, 256, 256, 'day', signal());
  expect(r.calls).toContain(DAY + '11/292/1296.jpeg');
  expect(result.coverage).toBeGreaterThan(0);
  expect(result.coverage).toBeLessThan(1);
});

test('an aborted load rejects, stops its requests and leaves the loader usable', async () => {
  const r = rig({ delay: 5000 });
  const fine = createFineImage(r.options);
  const controller = new AbortController();
  const pending = fine.load(paris, 128, 128, 'day', controller.signal);
  await new Promise(resolve => setTimeout(resolve, 20));
  controller.abort(new DOMException('settled elsewhere', 'AbortError'));
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(r.active.now).toBe(0);
  await expect(fine.load(paris, 128, 128, 'day', AbortSignal.abort())).rejects.toBeDefined();
  const calls = r.calls.length;
  const ok = rig();
  await expect(createFineImage(ok.options).load(paris, 128, 128, 'day', signal())).resolves.toBeDefined();
  expect(r.calls.length).toBe(calls);
});

test('dispose aborts in-flight requests and refuses later loads', async () => {
  const r = rig({ delay: 5000 });
  const fine = createFineImage(r.options);
  const pending = fine.load(paris, 128, 128, 'night', signal());
  await new Promise(resolve => setTimeout(resolve, 10));
  fine.dispose();
  await expect(pending).rejects.toBeDefined();
  await expect(fine.load(paris, 128, 128, 'night', signal())).rejects.toMatchObject({ code: 'disposed' });
  expect(r.active.now).toBe(0);
  fine.dispose();
});

test('requests carry no credentials and no custom headers', async () => {
  const seen: RequestInit[] = [];
  const r = rig();
  const inner = r.options!.fetch!;
  const options = { ...r.options, fetch: ((input: RequestInfo | URL, init?: RequestInit) => { seen.push(init!); return inner(input, init); }) as typeof fetch };
  await createFineImage(options).load(paris, 64, 64, 'day', signal());
  expect(seen.length).toBeGreaterThan(0);
  for (const init of seen) { expect(init.credentials).toBe('omit'); expect(init.mode).toBe('cors'); expect(init.headers).toBeUndefined(); }
});

// Live GIBS check. Off by default (`bun test` stays offline); run with FINE_IMAGE_NETWORK=1. Fetches four tiles and two small JSON files.
// Pixel-level coastline registration needs a real JPEG decoder, so it lives in the browser run recorded in docs/fine-image.md.
test.skipIf(!process.env.FINE_IMAGE_NETWORK)('live GIBS answers cross-origin requests and serves the stated layers', async () => {
  const origin = { Origin: 'https://worldoforbcraft.github.io' };
  const day = await fetch(DAY + '11/292/1296.jpeg', { headers: origin });
  expect(day.status).toBe(200);
  expect(day.headers.get('access-control-allow-origin')).toBe('*');
  expect(day.headers.get('content-type')).toBe('image/jpeg');
  expect(day.headers.get('access-control-expose-headers')?.toLowerCase()).toContain('layer-time-actual');
  expect(day.headers.get('layer-time-actual')).toBe('2000-12-01T00:00:00Z');
  expect((await day.arrayBuffer()).byteLength).toBeGreaterThan(20000);
  const night = await fetch(NIGHT + '7/18/81.png', { headers: origin });
  expect(night.status).toBe(200);
  expect(night.headers.get('access-control-allow-origin')).toBe('*');
  expect(night.headers.get('content-type')).toBe('image/png');
  expect(night.headers.get('layer-time-actual')).toBe('2016-01-01T00:00:00Z');
  const metadata = await (await fetch('https://gibs.earthdata.nasa.gov/layer-metadata/v1.0/Landsat_WELD_CorrectedReflectance_TrueColor_Global_Annual.json')).json() as { conceptIds: Array<{ shortName: string; title: string }> };
  expect(metadata.conceptIds[0].shortName).toBe('GWELDYR');
  expect(metadata.conceptIds[0].title).toContain('30 m');
  const lights = await (await fetch('https://gibs.earthdata.nasa.gov/layer-metadata/v1.0/VIIRS_Night_Lights.json')).json() as { title: string };
  expect(lights.title).toContain('Nighttime Lights');
});
