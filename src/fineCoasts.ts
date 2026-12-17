import type {GeoProjection, GeoStream} from 'd3-geo';
import {LatestRequest} from '@dajiaohuang/orbcraft';
import {ByteCache} from '@dajiaohuang/orbcraft/data/cache';
import {Admission, raceAbort} from '@dajiaohuang/orbcraft/data/concurrency';
import {fetchVerified, fetchVerifiedJson, isSha256Hex, type VerificationFailure} from '@dajiaohuang/orbcraft/data/verified';

// Optional fine shorelines for close views: GSHHG 2.3.7 high (8° tiles) and full (2° tiles) resolution, loaded per
// requested window from assets/coasts (built by tools/coasts/build.ts, see docs/fine-coasts.md). The Natural Earth
// layers in ./geography stay the base; draw() reports whether it drew complete, verified detail for the whole view.
// Vertices are GSHHG's own integer micro-degrees; display thinning happens on a copy while drawing.

export type FineCoastBounds = readonly [west: number, south: number, east: number, north: number];
export type FineCoastLevel = 'h' | 'f';

export interface FineCoastStats {
  /** The window of the latest request is loaded, verified and decoded. draw() may still draw an older ready window that covers the view. */
  ready: boolean;
  credit: string;
  sourceUrl: string;
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** GSHHG resolution of the ready window: 'h' high (~0.2 km), 'f' full (~0.1 km nominal). */
  level: FineCoastLevel | null;
  bounds: FineCoastBounds | null;
  tiles: number;
  points: number;
  cacheBytes: number;
  error?: string;
}

export interface FineCoasts {
  request(bounds: FineCoastBounds): void;
  draw(ctx: CanvasRenderingContext2D, projection: GeoProjection, options: {coasts: boolean; lakes: boolean}): boolean;
  stats(): FineCoastStats;
  dispose(): void;
}

export interface FineCoastOptions {
  /** Directory holding manifest.json (default 'assets/coasts/', relative to the page like ./geography). */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Byte budget of decoded tiles kept for reuse, apart from the window being drawn (default 32 MiB). */
  cacheBytes?: number;
  /** Tile downloads at once (default 4). */
  concurrency?: number;
  /** Vertices closer than this many device pixels to the previous drawn one are skipped while drawing (default 0.5). */
  tolerancePx?: number;
}

/** Largest window one request may span, in degrees, and the full-resolution threshold. */
export const FINE_COAST_LIMITS = {degrees: 16, fullSpanDegrees: 4, maxTiles: 12} as const;
export const FINE_COAST_CREDIT = 'Shorelines and lakes: GSHHG 2.3.7, P. Wessel (University of Hawaii) and W. H. F. Smith (NOAA), LGPL-3.0-or-later; ocean shorelines from WVS, lakes from CIA WDBII, Antarctic ice front from Bohlander and Scambos (2007).';
export const FINE_COAST_SOURCE = 'https://www.soest.hawaii.edu/pwessel/gshhg/';

// ---- tile format (shared with tools/coasts) ----

export const MAGIC = 0x5443434f; // 'OCCT' little-endian
export const FORMAT_VERSION = 1;
export const HEADER_BYTES = 24;
/** GSHHG stores integer micro-degrees; tiles keep them exactly. */
export const MICRO = 1_000_000;
export const RIVER_BIT = 16;
/** GSHHG resolution file and tile size per level. */
export const LEVELS: Record<FineCoastLevel, {id: FineCoastLevel; file: string; tileDegrees: number}> = {
  h: {id: 'h', file: 'gshhs_h.b', tileDegrees: 8},
  f: {id: 'f', file: 'gshhs_f.b', tileDegrees: 2},
};
/** Class byte: GSHHG level (1 ocean shoreline, 2 lake, 3 island in lake, 4 pond, 5 Antarctic ice front), +16 river-lake. */
export const isCoastClass = (c: number) => (c & 15) === 1 || (c & 15) === 5;
export const isLakeClass = (c: number) => (c & 15) >= 2 && (c & 15) <= 4;
export const columnsOf = (tileDegrees: number) => Math.round(360 / tileDegrees);
export const rowsOf = (tileDegrees: number) => Math.round(180 / tileDegrees);
export const tileKey = (col: number, row: number) => `${col}-${row}`;
export const unzigzag = (u: number) => u % 2 === 0 ? u / 2 : -(u + 1) / 2;

export interface DecodedTile {
  level: FineCoastLevel;
  col: number;
  row: number;
  /** Per piece: class byte, GSHHG polygon id, first point index and point count. */
  classes: Uint8Array;
  ids: Int32Array;
  starts: Uint32Array;
  counts: Uint32Array;
  /** Interleaved lon, lat in integer micro-degrees; longitudes in [-180, 180]. */
  points: Int32Array;
}

export class FineCoastError extends Error {
  constructor(readonly code: 'format' | 'integrity' | 'http' | 'range' | 'unavailable' | 'disposed', message: string) {
    super(message);
    this.name = 'FineCoastError';
  }
}

/** Decode a tile payload; throws FineCoastError('format') on any structural mismatch, including another tile than `expect`. */
export function decodeTile(bytes: Uint8Array, expect?: {level: FineCoastLevel; col: number; row: number}, maxPoints = 4_000_000): DecodedTile {
  const fail = (why: string): never => { throw new FineCoastError('format', why); };
  if (bytes.length < HEADER_BYTES) fail('payload shorter than its header');
  const u16 = (o: number) => bytes[o] | bytes[o + 1] << 8;
  const u32 = (o: number) => (bytes[o] | bytes[o + 1] << 8 | bytes[o + 2] << 16 | bytes[o + 3] << 24) >>> 0;
  if (u32(0) !== MAGIC) fail('not an Orbcraft coast tile');
  if (bytes[4] !== FORMAT_VERSION) fail(`unsupported format version ${bytes[4]}`);
  const level = String.fromCharCode(bytes[5]) as FineCoastLevel;
  const spec = LEVELS[level] ?? fail(`unknown level ${level}`);
  const col = u16(6), row = u16(8), degrees = u16(10), count = u32(12), total = u32(16);
  if (degrees !== spec.tileDegrees || col >= columnsOf(degrees) || row >= rowsOf(degrees)) fail('tile position out of range');
  if (expect && (expect.level !== level || expect.col !== col || expect.row !== row)) fail(`expected ${expect.level}/${expect.col}-${expect.row}, got ${level}/${col}-${row}`);
  if (total > maxPoints || count > total) fail('tile exceeds the point limit');
  let at = HEADER_BYTES;
  const varint = () => {
    let v = 0, scale = 1;
    for (;;) {
      if (at >= bytes.length) fail('truncated varint');
      const b = bytes[at++];
      v += (b & 127) * scale;
      if (b < 128) return v;
      scale *= 128;
      if (scale > 2 ** 49) fail('varint too long');
    }
  };
  const classes = new Uint8Array(count), ids = new Int32Array(count), starts = new Uint32Array(count), counts = new Uint32Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    if (at >= bytes.length) fail('truncated piece table');
    classes[i] = bytes[at++]; ids[i] = varint(); counts[i] = varint(); starts[i] = sum; sum += counts[i];
    if (counts[i] < 2) fail('piece with fewer than two points');
  }
  if (sum !== total) fail('piece counts do not add up');
  const size = degrees * MICRO, points = new Int32Array(total * 2);
  for (let axis = 0; axis < 2; axis++) {
    let v = axis === 0 ? -180 * MICRO + col * size : 90 * MICRO - row * size;
    const lim = axis === 0 ? 180 * MICRO : 90 * MICRO;
    for (let i = axis; i < points.length; i += 2) {
      v += unzigzag(varint());
      if (v < -lim || v > lim) fail('coordinate out of range');
      points[i] = v;
    }
  }
  if (at !== bytes.length) fail('trailing bytes');
  return {level, col, row, classes, ids, starts, counts, points};
}

/** Tiles of `tileDegrees` a window touches: columns wrap (east may exceed 180), rows clamp. */
export function tilesFor(bounds: FineCoastBounds, tileDegrees: number): {col: number; row: number}[] {
  const [west, south, east, north] = bounds;
  const cols = columnsOf(tileDegrees), rows = rowsOf(tileDegrees);
  const c0 = Math.floor((west + 180) / tileDegrees), c1 = Math.max(c0, Math.ceil((east + 180) / tileDegrees) - 1);
  const r0 = Math.max(0, Math.floor((90 - north) / tileDegrees)), r1 = Math.min(rows - 1, Math.max(r0, Math.ceil((90 - south) / tileDegrees) - 1));
  const out: {col: number; row: number}[] = [], seen = new Set<number>();
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
    const col = ((c % cols) + cols) % cols;
    if (seen.has(r * cols + col)) continue;
    seen.add(r * cols + col); out.push({col, row: r});
  }
  return out;
}

/** Level for a window: full resolution when it spans at most 4° of arc and needs at most 12 tiles, else high. */
export function levelFor(bounds: FineCoastBounds): FineCoastLevel {
  const [west, south, east, north] = bounds;
  // Longitude span counted at the window latitude nearest the equator, so the estimate never comes out too small.
  const nearest = south <= 0 && north >= 0 ? 0 : Math.min(Math.abs(south), Math.abs(north));
  const span = Math.max(north - south, (east - west) * Math.cos(nearest * Math.PI / 180));
  return span <= FINE_COAST_LIMITS.fullSpanDegrees && tilesFor(bounds, LEVELS.f.tileDegrees).length <= FINE_COAST_LIMITS.maxTiles ? 'f' : 'h';
}

function checkBounds(bounds: FineCoastBounds): FineCoastBounds {
  if (!bounds || bounds.length !== 4 || !bounds.every(Number.isFinite)) throw new RangeError('bounds must be four finite numbers [west, south, east, north]');
  const [west, south, east, north] = bounds;
  if (!(east > west) || !(north > south) || south < -90 || north > 90) throw new RangeError('bounds must have east > west, north > south and latitudes within ±90');
  if (east - west > FINE_COAST_LIMITS.degrees || north - south > FINE_COAST_LIMITS.degrees) throw new RangeError(`The window may span at most ${FINE_COAST_LIMITS.degrees} degrees`);
  const shift = Math.floor((west + 180) / 360) * 360; // west into [-180, 180)
  return [west - shift, south, east - shift, north];
}

// ---- manifest ----

interface LevelManifest {tileDegrees: number; tileTemplate: string; index: string; indexBytes: number; indexSha256: string}
interface Manifest {format: string; formatVersion: number; levels: Record<FineCoastLevel, LevelManifest>}
/** [gzip bytes, payload bytes, payload SHA-256, points] */
type Entry = [number, number, string, number];

const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_TILE_BYTES = 5 * 1024 * 1024;

function invalid(failure: VerificationFailure): FineCoastError {
  if (failure.kind === 'http') return new FineCoastError('http', `HTTP ${failure.status} for ${failure.label}`);
  if (failure.kind === 'sha256') return new FineCoastError('integrity', `SHA-256 mismatch for ${failure.label}`);
  return new FineCoastError('integrity', `Invalid bytes for ${failure.label}`);
}

const tileBytes = (t: DecodedTile) => t.points.byteLength + t.classes.byteLength + t.ids.byteLength + t.starts.byteLength + t.counts.byteLength + 128;

interface Ready {bounds: FineCoastBounds; level: FineCoastLevel; tiles: DecodedTile[]; id: number}
type PathLike = {moveTo(x: number, y: number): void; lineTo(x: number, y: number): void};

const STYLE = {
  coasts: {stroke: 'rgba(237,250,255,.42)', width: 0.8},
  lakes: {stroke: 'rgba(143,221,236,.45)', width: 0.55},
} as const;

export function createFineCoasts(onChange: () => void, options: FineCoastOptions = {}): FineCoasts {
  const base = (options.baseUrl ?? 'assets/coasts/').replace(/\/?$/, '/');
  const fetcher = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const cache = new ByteCache<DecodedTile, string>(options.cacheBytes ?? 32 * 1024 * 1024, tileBytes);
  const slots = new Admission(Math.max(1, Math.floor(options.concurrency ?? 4)));
  const tolerancePx = options.tolerancePx ?? 0.5;
  const latest = new LatestRequest<Ready>();
  const life = new AbortController();
  let manifest: Promise<Manifest> | undefined;
  const indexes = new Map<FineCoastLevel, Promise<Map<string, Entry>>>();
  let readyId = 0, disposed = false;
  let wanted: string | undefined, ready: Ready | undefined, status: FineCoastStats['status'] = 'idle', error: string | undefined;
  const paths = new Map<string, {key: string; path: PathLike | null; ops: number[]}>();

  const http = {fetch: fetcher, baseUrl: base, init: {credentials: 'same-origin' as const}, createError: invalid, timeoutMs: 30_000};
  function getJson(url: string, maximumBytes: number, signal: AbortSignal, sha256?: string, bytes?: number) {
    return fetchVerifiedJson({url, sha256, bytes}, {...http, maximumBytes, signal});
  }

  function loadManifest(signal: AbortSignal): Promise<Manifest> {
    manifest ??= (getJson('manifest.json', 256 * 1024, life.signal) as Promise<Manifest>).then(m => {
      if (m?.format !== 'orbcraft-coast-tiles' || m.formatVersion !== 1) throw new FineCoastError('format', 'unexpected coast manifest');
      for (const id of ['h', 'f'] as const) {
        const level = m.levels?.[id];
        if (!level || level.tileDegrees !== LEVELS[id].tileDegrees || !isSha256Hex(level.indexSha256) || !(level.indexBytes <= MAX_INDEX_BYTES)) throw new FineCoastError('format', `coast manifest level ${id} is invalid`);
      }
      return m;
    });
    manifest.catch(() => { manifest = undefined; });
    return raceAbort(manifest, signal);
  }

  function loadIndex(m: Manifest, level: FineCoastLevel, signal: AbortSignal): Promise<Map<string, Entry>> {
    let promise = indexes.get(level);
    if (!promise) {
      const spec = m.levels[level];
      promise = (getJson(spec.index, MAX_INDEX_BYTES, life.signal, spec.indexSha256, spec.indexBytes) as Promise<{level: string; tiles: Record<string, Entry>}>).then(json => {
        if (json?.level !== level || typeof json.tiles !== 'object') throw new FineCoastError('format', `coast index ${level} is invalid`);
        const map = new Map<string, Entry>();
        for (const [key, entry] of Object.entries(json.tiles)) {
          if (!/^\d+-\d+$/.test(key) || !Array.isArray(entry) || !(entry[0] > 0 && entry[0] < MAX_TILE_BYTES) || !(entry[1] > 0 && entry[1] <= MAX_TILE_BYTES) || !isSha256Hex(entry[2])) throw new FineCoastError('format', `coast index entry ${level}/${key} is invalid`);
          map.set(key, entry);
        }
        return map;
      });
      indexes.set(level, promise);
      promise.catch(() => indexes.delete(level));
    }
    return raceAbort(promise, signal);
  }

  function getTile(level: FineCoastLevel, col: number, row: number, entry: Entry, signal: AbortSignal): Promise<DecodedTile> {
    const id = `${level}/${tileKey(col, row)}`;
    const [bytes, sourceBytes, sourceSha256] = entry;
    // The body may arrive compressed or already decoded by HTTP. In both cases
    // verify the original little-endian payload before admitting the tile.
    return cache.get(id, shared => slots.run(async () => {
      const data = await fetchVerified({url: id + '.bin.gz', bytes, sourceBytes, sourceSha256},
        {...http, maximumBytes: Math.max(bytes, sourceBytes), signal: shared});
      shared.throwIfAborted();
      return decodeTile(new Uint8Array(data), {level, col, row});
    }, shared), {signal, abandon: 'defer'});
  }

  async function load(bounds: FineCoastBounds, signal: AbortSignal): Promise<Ready> {
    const m = await loadManifest(signal);
    const level = levelFor(bounds);
    const index = await loadIndex(m, level, signal);
    const wantedTiles = tilesFor(bounds, LEVELS[level].tileDegrees).filter(t => index.has(tileKey(t.col, t.row)));
    const tiles = await Promise.all(wantedTiles.map(t => getTile(level, t.col, t.row, index.get(tileKey(t.col, t.row))!, signal)));
    return {bounds, level, tiles, id: ++readyId};
  }

  function request(input: FineCoastBounds) {
    if (disposed) return;
    const bounds = checkBounds(input);
    const key = bounds.join(',');
    if (key === wanted) return;
    wanted = key;
    if (ready && ready.bounds.join(',') === key) { latest.cancel(); status = 'ready'; return; }
    status = 'loading'; error = undefined;
    void latest.run(signal => load(bounds, signal), result => {
      if (disposed) return;
      ready = result; status = 'ready'; error = undefined; paths.clear(); onChange();
    }).catch((reason: unknown) => {
      if (disposed || wanted !== key) return;
      status = 'error'; error = reason instanceof Error ? reason.message : String(reason); wanted = undefined; onChange();
    });
  }

  /** Whether every sampled visible pixel of the canvas inverts to a position inside the ready window. */
  function covers(projection: GeoProjection, bounds: FineCoastBounds, width: number, height: number): boolean {
    const invert = projection.invert;
    if (!invert) return false;
    const [west, south, east, north] = bounds, eps = 1e-6, steps = 8;
    for (let j = 0; j <= steps; j++) for (let i = 0; i <= steps; i++) {
      const px = 0.5 + i / steps * (width - 1), py = 0.5 + j / steps * (height - 1);
      const ll = invert([px, py]);
      if (!ll || !Number.isFinite(ll[0]) || !Number.isFinite(ll[1])) continue;
      const back = projection(ll);
      if (!back || Math.hypot(back[0] - px, back[1] - py) > 1) continue; // off the map (sky, outside the frame)
      if (ll[1] < south - eps || ll[1] > north + eps) return false;
      const lon = west + ((((ll[0] - west) % 360) + 360) % 360);
      if (lon > east + eps && lon - 360 < west - eps) return false;
    }
    return true;
  }

  /** Projection-unit pixels per micro-degree of longitude and latitude, the largest found over the window. */
  function scales(projection: GeoProjection, bounds: FineCoastBounds): [number, number] {
    const [west, south, east, north] = bounds, d = 1e-3;
    let sx = 0, sy = 0;
    for (const lon of [west, (west + east) / 2, east]) for (const lat of [south, (south + north) / 2, north]) {
      const p = projection([lon, lat]), px = projection([lon + d, lat]), py = projection([lon, Math.min(90, lat + d)]);
      if (!p || !px || !py) continue;
      const ax = Math.hypot(px[0] - p[0], px[1] - p[1]) / d, ay = Math.hypot(py[0] - p[0], py[1] - p[1]) / d;
      if (Number.isFinite(ax)) sx = Math.max(sx, ax);
      if (Number.isFinite(ay)) sy = Math.max(sy, ay);
    }
    return [sx / MICRO, sy / MICRO];
  }

  function trace(path: PathLike, projection: GeoProjection, r: Ready, layer: 'coasts' | 'lakes', tolerance: number) {
    const [sx, sy] = scales(projection, r.bounds), thin = sx > 0 && sy > 0 && tolerance > 0;
    let first = true;
    const sink: GeoStream = {
      point(x, y) { if (first) { path.moveTo(x, y); first = false; } else path.lineTo(x, y); },
      lineStart() { first = true; }, lineEnd() {}, polygonStart() {}, polygonEnd() {}, sphere() {},
    };
    // GSHHG segments are short next to a pixel at the scales this layer serves, so d3's adaptive great-circle resampling
    // only costs time here. The stream is made with precision 0 and the caller's precision is put back at once (d3 binds
    // the resampler when the stream is made); clipping is unchanged.
    const precision = projection.precision();
    projection.precision(0);
    let stream: GeoStream;
    try { stream = projection.stream(sink); } finally { projection.precision(precision); }
    const want = layer === 'coasts' ? isCoastClass : isLakeClass;
    let drawn = 0;
    for (const t of r.tiles) {
      const pts = t.points;
      for (let p = 0; p < t.classes.length; p++) {
        if (!want(t.classes[p])) continue;
        const start = t.starts[p] * 2, end = start + t.counts[p] * 2;
        stream.lineStart();
        let lx = pts[start], ly = pts[start + 1];
        stream.point(lx / MICRO, ly / MICRO); drawn++;
        for (let i = start + 2; i < end; i += 2) {
          const x = pts[i], y = pts[i + 1];
          if (thin && i < end - 2 && Math.abs(x - lx) * sx + Math.abs(y - ly) * sy < tolerance) continue;
          stream.point(x / MICRO, y / MICRO); drawn++;
          lx = x; ly = y;
        }
        stream.lineEnd();
      }
    }
    return drawn;
  }

  function draw(ctx: CanvasRenderingContext2D, projection: GeoProjection, layers: {coasts: boolean; lakes: boolean}): boolean {
    if (disposed || !ready) return false;
    const transform = ctx.getTransform();
    const scale = Math.hypot(transform.a, transform.b) || 1;
    const width = ctx.canvas.width / scale, height = ctx.canvas.height / (Math.hypot(transform.c, transform.d) || 1);
    if (!covers(projection, ready.bounds, width, height)) return false;
    const r = ready, tolerance = tolerancePx / scale;
    const key = JSON.stringify([r.id, projection.scale(), projection.translate(), projection.rotate(), projection.center(), projection.angle(),
      projection.clipAngle(), projection.clipExtent(), projection.precision(), projection.reflectX(), projection.reflectY(), width, height, tolerance]);
    ctx.save();
    for (const layer of ['lakes', 'coasts'] as const) {
      if (!layers[layer]) continue;
      let cached = paths.get(layer);
      if (!cached || cached.key !== key) {
        if (typeof Path2D !== 'undefined') {
          const path = new Path2D();
          trace(path, projection, r, layer, tolerance);
          cached = {key, path, ops: []};
        } else {
          // No Path2D (workers without it, tests): record the moves once and replay them into the context.
          const ops: number[] = [];
          trace({moveTo: (x, y) => ops.push(0, x, y), lineTo: (x, y) => ops.push(1, x, y)}, projection, r, layer, tolerance);
          cached = {key, path: null, ops};
        }
        paths.set(layer, cached);
      }
      ctx.strokeStyle = STYLE[layer].stroke; ctx.lineWidth = STYLE[layer].width;
      if (cached.path) ctx.stroke(cached.path as Path2D);
      else {
        ctx.beginPath();
        for (let i = 0; i < cached.ops.length; i += 3) (cached.ops[i] ? ctx.lineTo : ctx.moveTo).call(ctx, cached.ops[i + 1], cached.ops[i + 2]);
        ctx.stroke();
      }
    }
    ctx.restore();
    return true;
  }

  function stats(): FineCoastStats {
    let points = 0;
    for (const t of ready?.tiles ?? []) points += t.points.length / 2;
    return {
      ready: status === 'ready' && ready !== undefined, credit: FINE_COAST_CREDIT, sourceUrl: FINE_COAST_SOURCE, status,
      level: ready?.level ?? null, bounds: ready?.bounds ?? null, tiles: ready?.tiles.length ?? 0, points, cacheBytes: cache.diagnostics.bytes,
      ...(error ? {error} : {}),
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    latest.cancel(); life.abort();
    cache.clear({abort: true}); indexes.clear(); paths.clear();
    ready = undefined; status = 'idle';
  }

  return {request, draw, stats, dispose};
}
