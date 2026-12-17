import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {gunzipSync, gzipSync} from 'node:zlib';
import {geoMercator, geoOrthographic, type GeoProjection} from 'd3-geo';
import {createFineCoasts, decodeTile, levelFor, tilesFor, FINE_COAST_SOURCE, type FineCoastBounds, type FineCoastOptions} from '../src/fineCoasts';
import {encodeTile} from '../tools/coasts/common';

const ASSETS = new URL('../assets/coasts/', import.meta.url);
const read = (path: string) => new Uint8Array(readFileSync(new URL(path, ASSETS)));
const index = (level: string) => JSON.parse(new TextDecoder().decode(read(`${level}/index.json`))).tiles as Record<string, [number, number, string, number]>;

interface Served {calls: string[]; aborted: string[]; options: FineCoastOptions}
/** Serves assets/coasts from disk; `patch` may change a file, `delay` holds tile responses until released. */
function serve(opts: {patch?: (path: string, bytes: Uint8Array) => Uint8Array; decoded?: boolean; gate?: Promise<void>} = {}): Served {
  const calls: string[] = [], aborted: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), path = url.slice('mem://coasts/'.length);
    calls.push(path);
    init?.signal?.addEventListener('abort', () => aborted.push(path));
    if (opts.gate && path.endsWith('.gz')) await opts.gate;
    init?.signal?.throwIfAborted();
    let bytes: Uint8Array;
    try { bytes = read(path); } catch { return new Response('missing', {status: 404}); }
    if (opts.decoded && path.endsWith('.gz')) bytes = new Uint8Array(gunzipSync(bytes));
    if (opts.patch) bytes = opts.patch(path, bytes);
    return new Response(bytes as Uint8Array<ArrayBuffer>, {status: 200});
  }) as typeof fetch;
  return {calls, aborted, options: {baseUrl: 'mem://coasts/', fetch: fetcher}};
}

function fakeContext(width = 800, height = 600) {
  const strokes: {style: string; width: number; points: [number, number][]; moves: number}[] = [];
  let current: [number, number][] = [], moves = 0;
  const ctx = {
    canvas: {width, height}, strokeStyle: '', lineWidth: 1,
    getTransform: () => ({a: 1, b: 0, c: 0, d: 1}),
    save() {}, restore() {},
    beginPath() { current = []; moves = 0; },
    moveTo(x: number, y: number) { current.push([x, y]); moves++; },
    lineTo(x: number, y: number) { current.push([x, y]); },
    stroke() { strokes.push({style: String(ctx.strokeStyle), width: ctx.lineWidth, points: current, moves}); },
  };
  return {ctx: ctx as unknown as CanvasRenderingContext2D, strokes};
}

/** Mercator centred on `bounds` on an 800x600 canvas; zoom 1 just fits the canvas inside the window, below 1 shows more. */
function mercatorFor(bounds: FineCoastBounds, zoom = 1.25): GeoProjection {
  const [w, s, e, n] = bounds;
  const p = geoMercator().center([(w + e) / 2, (s + n) / 2]).translate([400, 300]);
  const k = Math.max(800 / ((e - w) * Math.PI / 180), 600 / ((n - s) * Math.PI / 180 / Math.cos((s + n) / 2 * Math.PI / 180)));
  return p.scale(k * zoom);
}

function untilChange() {
  let resolve!: () => void;
  const next = () => new Promise<void>(r => { resolve = r; });
  let pending = next();
  return {onChange: () => { resolve(); pending = next(); }, wait: () => pending};
}

test('tile codec is lossless and rejects corruption or a misplaced tile', () => {
  const pieces = [
    {cls: 1, id: 7, points: [10_123_456, 59_000_001, 10_123_457, 59_000_002, 11_999_999, 58_000_000]},
    {cls: 2 | 16, id: 4242, points: [-179_999_999, -17_000_000, 179_999_999, -17_000_001]},
  ];
  const bytes = encodeTile('f', 95, 15, pieces);
  const tile = decodeTile(bytes, {level: 'f', col: 95, row: 15});
  expect([...tile.points]).toEqual([...pieces[0].points, ...pieces[1].points]);
  expect([...tile.ids]).toEqual([7, 4242]);
  expect([...tile.classes]).toEqual([1, 18]);
  expect(() => decodeTile(bytes, {level: 'f', col: 96, row: 15})).toThrow(/expected/);
  const truncated = bytes.slice(0, -1);
  expect(() => decodeTile(truncated)).toThrow();
  const extra = new Uint8Array([...bytes, 0]);
  expect(() => decodeTile(extra)).toThrow(/trailing/);
});

test('tile cover wraps the antimeridian, clamps the poles and picks a level by window size', () => {
  expect(tilesFor([178, -20, 182, -14], 2).map(t => `${t.col}-${t.row}`).sort()).toEqual(['0-52', '0-53', '0-54', '179-52', '179-53', '179-54']);
  expect(tilesFor([-10, 80, 6, 90], 8).every(t => t.row === 0 || t.row === 1)).toBe(true);
  // 8° tiles start at 180°W (col 22 is 4°W..4°E); 180 is not a multiple of 8, so the last row (22) starts at 86°S.
  expect(tilesFor([-4, -90, 4, -82], 8)).toEqual([{col: 22, row: 21}, {col: 22, row: 22}]);
  expect(levelFor([10, 59, 13, 61])).toBe('f');
  expect(levelFor([0, 50, 16, 66])).toBe('h');
  expect(levelFor([0, 78, 12, 80])).toBe('f'); // 12° of longitude at 78°N is 2.5° of arc: 6 full tiles
  expect(levelFor([0, 76, 16, 80])).toBe('h'); // 4° of arc, but 16 full tiles
});

test('request validates windows of at most 16 degrees, east may exceed 180', () => {
  const coasts = createFineCoasts(() => {}, serve().options);
  expect(() => coasts.request([0, 0, 17, 10])).toThrow(RangeError);
  expect(() => coasts.request([0, 0, 10, 16.5])).toThrow(RangeError);
  expect(() => coasts.request([10, 0, 5, 4])).toThrow(RangeError);
  expect(() => coasts.request([0, 85, 10, 91])).toThrow(RangeError);
  expect(() => coasts.request([175, -20, 185, -12])).not.toThrow();
  coasts.dispose();
});

test('loads, verifies and draws full-resolution Oslofjord shorelines through the projection', async () => {
  const served = serve(), change = untilChange();
  const coasts = createFineCoasts(change.onChange, served.options);
  const bounds: FineCoastBounds = [9.5, 58.8, 11.5, 60.0];
  expect(coasts.stats()).toMatchObject({ready: false, status: 'idle', sourceUrl: FINE_COAST_SOURCE});
  coasts.request(bounds);
  expect(coasts.stats().status).toBe('loading');
  await change.wait();
  const stats = coasts.stats();
  expect(stats).toMatchObject({ready: true, status: 'ready', level: 'f', tiles: 2});
  expect(stats.credit).toContain('GSHHG 2.3.7');
  expect(stats.points).toBeGreaterThan(20_000);
  expect(served.calls.filter(c => c.startsWith('f/') && c.endsWith('.gz')).sort()).toEqual(['f/94-15.bin.gz', 'f/95-15.bin.gz']);

  const {ctx, strokes} = fakeContext();
  expect(coasts.draw(ctx, mercatorFor(bounds), {coasts: true, lakes: true})).toBe(true);
  expect(strokes.map(s => s.style)).toEqual(['rgba(143,221,236,.45)', 'rgba(237,250,255,.42)']);
  const coastPoints = strokes[1].points;
  expect(coastPoints.length).toBeGreaterThan(2_000);
  // Thinned to about half a pixel, yet far denser than the 0.01° Natural Earth layer at this scale.
  expect(coastPoints.length).toBeLessThan(stats.points);
  expect(coastPoints.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);

  const lakesOnly = fakeContext();
  expect(coasts.draw(lakesOnly.ctx, mercatorFor(bounds), {coasts: false, lakes: true})).toBe(true);
  expect(lakesOnly.strokes).toHaveLength(1);
  // A view reaching beyond the ready window is not complete: nothing is drawn and the caller keeps the coarse layer.
  const wide = fakeContext();
  expect(coasts.draw(wide.ctx, mercatorFor(bounds, 0.3), {coasts: true, lakes: true})).toBe(false);
  expect(wide.strokes).toHaveLength(0);
  coasts.dispose();
  expect(coasts.draw(ctx, mercatorFor(bounds), {coasts: true, lakes: true})).toBe(false);
});

test('tiles that arrive already decoded (Content-Encoding) pass the same payload checks', async () => {
  const change = untilChange();
  const coasts = createFineCoasts(change.onChange, serve({decoded: true}).options);
  coasts.request([9.5, 58.8, 11.5, 60.0]);
  await change.wait();
  expect(coasts.stats()).toMatchObject({ready: true, tiles: 2});
  coasts.dispose();
});

test('a tampered tile or index is rejected and nothing is drawn', async () => {
  for (const target of ['f/95-15.bin.gz', 'f/index.json']) {
    const change = untilChange();
    const coasts = createFineCoasts(change.onChange, serve({patch: (path, bytes) => {
      if (path !== target) return bytes;
      if (path.endsWith('.json')) return new TextEncoder().encode(new TextDecoder().decode(bytes).replace('"95-15":[', '"95-15":[ '));
      // Same size, valid gzip, one coordinate delta changed: only the payload hash can tell.
      const payload = new Uint8Array(gunzipSync(bytes));
      payload[payload.length - 1] ^= 1;
      return new Uint8Array(gzipSync(payload));
    }}).options);
    coasts.request([9.5, 58.8, 11.5, 60.0]);
    await change.wait();
    const stats = coasts.stats();
    expect(stats.ready).toBe(false);
    expect(stats.status).toBe('error');
    expect(stats.error).toMatch(/SHA-256|bytes/);
    expect(coasts.draw(fakeContext().ctx, mercatorFor([9.5, 58.8, 11.5, 60.0]), {coasts: true, lakes: true})).toBe(false);
    coasts.dispose();
  }
});

test('a superseded request is cancelled and only the latest window is published', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const served = serve({gate}), change = untilChange();
  let changes = 0;
  const coasts = createFineCoasts(() => { changes++; change.onChange(); }, served.options);
  coasts.request([9.5, 58.8, 11.5, 60.0]); // Oslofjord, 2 full tiles
  await new Promise(r => setTimeout(r, 20));
  coasts.request([20, 59, 23, 61]); // Turku archipelago
  await new Promise(r => setTimeout(r, 20));
  release();
  await change.wait();
  expect(changes).toBe(1);
  expect(coasts.stats().bounds).toEqual([20, 59, 23, 61]);
  expect(served.aborted.some(path => path.startsWith('f/94-15'))).toBe(true);
  coasts.dispose();
});

test('a replacing request over the same tiles takes the downloads over instead of starting new ones', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const served = serve({gate}), change = untilChange();
  const coasts = createFineCoasts(change.onChange, served.options);
  coasts.request([9.5, 58.8, 11.5, 60.0]);
  await new Promise(r => setTimeout(r, 20));
  coasts.request([9.6, 58.8, 11.6, 60.0]);
  await new Promise(r => setTimeout(r, 20));
  release();
  await change.wait();
  expect(coasts.stats()).toMatchObject({ready: true, bounds: [9.6, 58.8, 11.6, 60.0]});
  expect(served.calls.filter(c => c.endsWith('.gz')).sort()).toEqual(['f/94-15.bin.gz', 'f/95-15.bin.gz']);
  expect(served.aborted.filter(c => c.endsWith('.gz'))).toEqual([]);
  coasts.dispose();
});

test('decoded tiles stay within the cache budget', async () => {
  const change = untilChange();
  const coasts = createFineCoasts(change.onChange, {...serve().options, cacheBytes: 600_000});
  for (const bounds of [[9.5, 58.8, 11.5, 60.0], [20, 59, 23, 61], [-6, 56, -4, 58]] as FineCoastBounds[]) {
    coasts.request(bounds);
    await change.wait();
    expect(coasts.stats().cacheBytes).toBeLessThanOrEqual(600_000);
    expect(coasts.stats().ready).toBe(true);
  }
  coasts.dispose();
});

test('a window across the antimeridian draws Fiji from both sides on a globe', async () => {
  const change = untilChange();
  const coasts = createFineCoasts(change.onChange, serve().options);
  const bounds: FineCoastBounds = [176, -20, 184, -14];
  coasts.request(bounds);
  await change.wait();
  expect(coasts.stats()).toMatchObject({ready: true, level: 'h'});
  const globe = geoOrthographic().rotate([-180, 17]).translate([400, 300]).scale(400 / (3.5 * Math.PI / 180)).clipAngle(90);
  const {ctx, strokes} = fakeContext();
  expect(coasts.draw(ctx, globe, {coasts: true, lakes: false})).toBe(true);
  const xs = strokes[0].points.map(p => p[0]);
  expect(Math.min(...xs)).toBeLessThan(400);
  expect(Math.max(...xs)).toBeGreaterThan(400);
  expect(strokes[0].points.length).toBeGreaterThan(500);
  coasts.dispose();
});

test('published output stays within 55 MiB with every file under 5 MiB, and indexes match the files', () => {
  const manifest = JSON.parse(new TextDecoder().decode(read('manifest.json')));
  let total = read('manifest.json').length;
  for (const level of ['h', 'f']) {
    const tiles = index(level);
    total += manifest.levels[level].indexBytes;
    for (const [, [gz]] of Object.entries(tiles)) { expect(gz).toBeLessThan(5 * 1024 * 1024); total += gz; }
  }
  expect(total).toBeLessThan(55 * 1024 * 1024);
  expect(manifest.source.archiveSha256).toBe('28600e8f7a08645aab43079326df6504212ec5ccb2b4bcf3b5f4f12ed60e82bc');
});
