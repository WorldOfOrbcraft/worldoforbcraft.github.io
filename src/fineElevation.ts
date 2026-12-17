// Fine Earth relief read straight from public range-addressable rasters (see docs/fine-elevation.md).
// Land: Copernicus GLO-30, falling back to GLO-90 per tile. Sea floor and ice surface: ETOPO 2022 15″,
// falling back to GEBCO 2023 per tile. Samples are exact source values; nothing is interpolated.
import {
  createReliefWindow, gridTiles, revealRangeHeaders, RELIEF_MISSING,
  type ReliefBounds, type ReliefLayer, type ReliefWindowFailure, type ReliefWindowSource,
} from '@dajiaohuang/orbcraft/data/relief-window';

export type FineBounds = readonly [west: number, south: number, east: number, north: number];

export interface FineElevationResult {
  /** North-up, row-major, cell-centred metres above the stated datum; NaN where no source has a sample. */
  values: Float32Array;
  /** Attribution of each source that supplied at least one cell. */
  sources: string[];
  /** Coarsest latitude spacing, in arc-seconds, of the samples actually used. */
  arcSeconds: number;
  /** Vertical datum(s) of the samples, joined with `; ` when sources differ. */
  datum: string;
  /** Per cell, the index into `sources`; 255 (`FINE_MISSING`) where missing. */
  sourceIndex: Uint8Array;
  /** Per source: spacing, overview (aggregated) and repeated-sample flags, cell count. */
  layers: ReliefWindowSource[];
  missing: number;
  /** Tiles that failed for reasons other than not existing; their fallbacks were tried. */
  failures: ReliefWindowFailure[];
}

export interface FineElevation {
  load(bounds: FineBounds, width: number, height: number, signal: AbortSignal): Promise<FineElevationResult>;
  clear(): void;
}

export interface FineElevationOptions {
  /** Override the per-source fetch, e.g. for tests or a same-origin mirror. */
  fetch?: typeof fetch;
  /** Tile reads slower than this fall back. Default 30 s. */
  tileTimeoutMs?: number;
  /** Read full-resolution samples only, never aggregated overviews. Costs many more bytes for wide windows. */
  exact?: boolean;
}

export const FINE_MISSING = RELIEF_MISSING;
export const FINE_MAX_SPAN = 3;
export const FINE_MAX_SIZE = 1024;

const OPENTOPOGRAPHY = 'https://opentopography.s3.sdsc.edu/raster';
const NOAA_ETOPO = 'https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/15s/15s_surface_elev_gtif';

const pad = (value: number, digits: number) => String(Math.abs(value)).padStart(digits, '0');
const ns = (lat: number) => `${lat >= 0 ? 'N' : 'S'}${pad(lat, 2)}`;
const ew = (lon: number) => `${lon >= 0 ? 'E' : 'W'}${pad(lon, 3)}`;

/** Copernicus DEM tile name for the 1° cell whose south-west corner is (lon, lat); `code` 10 is GLO-30, 30 is GLO-90. */
export function copernicusName(lon: number, lat: number, code: 10 | 30) {
  return `Copernicus_DSM_${code}_${ns(lat)}_00_${ew(lon)}_00_DEM`;
}

/** ETOPO 2022 15″ tiles are 15° squares named by their north-west corner. */
export function etopoName(lon: number, south: number) {
  return `ETOPO_2022_v1_15s_${ns(south + 15)}${ew(lon)}_surface.tif`;
}

/** GEBCO 2023 tiles on OpenTopography are 90° squares. */
export function gebcoName(lon: number, south: number) {
  const f = (value: number) => value.toFixed(1);
  return `gebco_2023_n${f(south + 90)}_s${f(south)}_w${f(lon)}_e${f(lon + 90)}.tif`;
}

// Copernicus flattens open sea to exactly 0 m. Such a cell keeps the sea floor beneath it; real land
// below sea level (Dead Sea, Caspian shore) is negative and non-zero, so it is kept.
const landOverSea = (value: number, below: number) => value !== 0 || !(below < 0);

export const FINE_SOURCES = {
  glo30: 'Copernicus DEM GLO-30 © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS by the European Union and ESA, all rights reserved. Via OpenTopography',
  glo90: 'Copernicus DEM GLO-90 © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS by the European Union and ESA, all rights reserved. Via OpenTopography',
  etopo: 'NOAA NCEI ETOPO 2022 15″ ice surface (CC0 1.0)',
  gebco: 'GEBCO Compilation Group (2023) GEBCO 2023 Grid, doi:10.5285/f98b053b-0cbc-6c23-e053-6c86abc0af7b; via OpenTopography',
} as const;

export function fineElevationLayers(options: FineElevationOptions = {}): ReliefLayer[] {
  const fetch = options.fetch;
  const request = {credentials: 'omit', mode: 'cors'} as const;
  const overviews = !options.exact;
  const gebco: ReliefLayer = {
    id: 'gebco-2023', source: FINE_SOURCES.gebco, datum: 'MSL',
    tiles: gridTiles(90, (lon, south) => `${OPENTOPOGRAPHY}/GEBCOIceTopo/GEBCOIceTopo/${gebcoName(lon, south)}`),
    valid: [-11500, 9000],
    range: {fetch, request, version: 'GEBCO_2023'},
    overviews,
  };
  const etopo: ReliefLayer = {
    id: 'etopo-2022-15s', source: FINE_SOURCES.etopo, datum: 'EGM2008',
    tiles: gridTiles(15, (lon, south) => `${NOAA_ETOPO}/${etopoName(lon, south)}`),
    valid: [-11500, 9000],
    // NOAA answers ranges with Access-Control-Allow-Origin: * but does not expose Content-Range or ETag.
    range: {fetch: revealRangeHeaders(fetch), request, version: 'ETOPO_2022_v1'},
    overviews,
    fallback: gebco,
  };
  const glo90: ReliefLayer = {
    id: 'copernicus-glo90', source: FINE_SOURCES.glo90, datum: 'EGM2008',
    tiles: gridTiles(1, (lon, south) => `${OPENTOPOGRAPHY}/COP90/COP90_hh/${copernicusName(lon, south, 30)}.tif`),
    valid: [-500, 9000], accept: landOverSea,
    range: {fetch, request, version: 'COP90_2024'},
    overviews,
  };
  const glo30: ReliefLayer = {
    id: 'copernicus-glo30', source: FINE_SOURCES.glo30, datum: 'EGM2008',
    tiles: gridTiles(1, (lon, south) => `${OPENTOPOGRAPHY}/COP30/COP30_hh/${copernicusName(lon, south, 10)}.tif`),
    valid: [-500, 9000], accept: landOverSea,
    range: {fetch, request, version: 'COP30_2024'},
    overviews,
    fallback: glo90,
  };
  return [etopo, glo30];
}

/**
 * Fine relief for windows of at most 3° × 3° and 1024 × 1024 cells. `east` may exceed 180 to cross the antimeridian.
 * Range bytes, opened rasters and absent tiles are cached across loads; `clear()` releases them.
 */
export function createFineElevation(options: FineElevationOptions = {}): FineElevation {
  const window = createReliefWindow({
    layers: fineElevationLayers(options),
    maxSpan: FINE_MAX_SPAN, maxSize: FINE_MAX_SIZE,
    tileTimeoutMs: options.tileTimeoutMs,
  });
  return {
    load: (bounds, width, height, signal) => window.load(bounds as ReliefBounds, width, height, signal),
    clear: () => window.clear(),
  };
}
