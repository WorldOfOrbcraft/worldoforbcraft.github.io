// Static sea-water connectivity at 60 arc-seconds (assets/hydro, docs/hydro.md) for the Earth page.
// A window is a copy of native source cells for the shader; `sample` reads what is cached; nothing is smoothed.
import {
  createHydroTiles, fetchHydroManifest, parseHydroManifest,
  type HydroBounds, type HydroSample, type HydroTiles, type HydroWindow as LibraryWindow,
} from '@dajiaohuang/orbcraft/data/hydro-tiles';
// Only the small fields that decide how the files decode (including the spill plane, absolute or excess) are inlined
// by the bundler, so the first frame waits for no manifest. They follow assets/hydro/manifest.json on every build.
// `bun run build` after a new `tools/hydro/build.ts` run, and the page reads the new representation.
import {
  format, formatVersion, width, height, bounds, rowOrder, columnOrder, tileSize, columns, rows, tileTemplate,
  encoding, overview as overviewFiles, build, tilesPayloadSha256,
} from '../assets/hydro/manifest.json';

export type HydroWindow = LibraryWindow;
export type { HydroBounds };

export interface Hydro {
  /** Read the overview (2160 x 1080, 600″). Calls again retry a failure and join one in flight. */
  load(): Promise<void>;
  /** The whole globe at 600″, once `load` finished. */
  readonly overview: HydroWindow | undefined;
  /** The cell of the finest cached tile at a point, else of the overview; undefined where neither is cached or the cell has no data.
   * `spill` is Infinity for a cell no ocean path reaches. */
  sample(lon: number, lat: number): { height: number; spill: number; arcSeconds: number } | undefined;
  /** Fetch the 60″ tile of a point in the background; `onChange` runs once it can be sampled. Failures are quiet and may be requested again. */
  request(lon: number, lat: number): void;
  /** Native cell centres covering `bounds` (each side at most 28°), aligned outward to the source grid with one cell around, rows cut at the poles, east may pass 180. */
  window(bounds: readonly [number, number, number, number], signal: AbortSignal): Promise<HydroWindow>;
  dispose(): void;
}

export interface HydroOptions {
  /** Folder of the assets. Default `assets/hydro/`. */
  baseUrl?: string | URL;
  fetch?: typeof fetch;
  /** Retry timing, for tests. */
  retryDelayMs?: number;
  /** Compare the live manifest with the inlined fields after `load`. Default true. */
  verify?: boolean;
}

export const HYDRO_MAX_SPAN = 28;
const ROOT = 'assets/hydro/';
const inlined = { format, formatVersion, width, height, bounds, rowOrder, columnOrder, tileSize, columns, rows, tileTemplate, encoding, overview: overviewFiles, build, tilesPayloadSha256 };

export function createHydro(onChange: () => void, options: HydroOptions = {}): Hydro {
  const given = options.baseUrl ?? ROOT, folder = given instanceof URL ? given.href : given;
  const fetcher = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const tiles: HydroTiles = createHydroTiles({
    baseUrl: folder, manifest: inlined, fetch: fetcher, maxSpan: HYDRO_MAX_SPAN, retryDelayMs: options.retryDelayMs,
  });
  let disposed = false, loading: Promise<void> | undefined, stale: Error | undefined;

  // The inlined fields describe the build the page was made from. If the folder was replaced since (another spill
  // plane, other checksums), its bytes would decode to plausible but wrong levels, so stop using them.
  async function verify(): Promise<void> {
    try {
      const live = parseHydroManifest(await fetchHydroManifest(`${folder}${folder.endsWith('/') ? '' : '/'}manifest.json`, { fetch: fetcher }));
      if (disposed || live.fingerprint === tiles.grid?.fingerprint) return;
      stale = new Error('The hydro assets changed after this page was built; reload the page.');
      tiles.clear();
      onChange();
    } catch {
      // Offline or an unreadable manifest is not a mismatch; decoding checks still guard every tile.
    }
  }

  const guard = () => { if (stale) throw stale; };

  return {
    load() {
      if (disposed) return Promise.reject(new DOMException('Hydro was disposed', 'AbortError'));
      return loading ??= (async () => {
        guard();
        await tiles.overview();
        if (disposed) return;
        onChange();
        if (options.verify !== false) void verify();
      })().catch(error => { loading = undefined; throw error; });
    },
    get overview() { return stale ? undefined : tiles.loadedOverview; },
    sample(lon, lat): HydroSample | undefined {
      return stale ? undefined : tiles.sample(lon, lat);
    },
    request(lon, lat) {
      if (disposed || stale) return;
      const known = tiles.sample(lon, lat), fine = tiles.grid?.arcSeconds;
      if (known && fine !== undefined && known.arcSeconds <= fine) return;
      tiles.request(lon, lat).then(() => { if (!disposed && !stale) onChange(); }, () => undefined);
    },
    async window(area, signal) {
      guard();
      const result = await tiles.window(area as HydroBounds, signal);
      guard();
      return result;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      tiles.dispose();
    },
  };
}
