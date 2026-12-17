import {
  createImageWindowLoader, imageWindowToCanvas, ImageWindowError,
  type GeographicPyramid, type ImageWindowLoader, type ImageWindowLoaderOptions, type ImageWindowSource,
} from '@dajiaohuang/orbcraft/data/image-window';

// Browser-side, on-demand fine imagery for the close-up globe. The local 16K day / 4K night maps stay the base; this
// adds a small viewport window from NASA GIBS (public, keyless, CORS-enabled) once the view has settled.
// Layers, dates and resolutions are the ones GIBS itself reports (WMTS capabilities and layer-metadata, 2026-12-17):
//   day   Landsat_WELD_CorrectedReflectance_TrueColor_Global_Annual   31.25m matrix, level 11 = 30.6 m, JPEG,  2000-12-01
//   night VIIRS_Night_Lights (lights only, alpha)                     500m matrix,   level 7  = 489 m,  PNG,   2016-01-01
// Nothing is generated: tiles GIBS has no data for (black or white filled JPEG, transparent PNG, 404) stay transparent.

export type FineImageMode = 'day' | 'night';
export type FineImageBounds = readonly [west: number, south: number, east: number, north: number];

export interface FineImageResult {
  /** Equirectangular pixel-centre grid, north up, RGBA; pixels without data are fully transparent. */
  image: HTMLCanvasElement;
  credit: string;
  sourceUrl: string;
  /** North-south sample spacing of the source tiles used (not the canvas pixel size). */
  metres: number;
  /** Date of the imagery as served (`YYYY-MM-DD`). Annual composites: the composite's GIBS date, not "today". */
  date: string;
  /** Share of canvas pixels that carry data (0..1). 0 means GIBS has nothing here (ocean, polar night, outside coverage). */
  coverage: number;
}

export interface FineImage {
  load(bounds: FineImageBounds, width: number, height: number, mode: FineImageMode, signal: AbortSignal): Promise<FineImageResult>;
  dispose(): void;
}

export interface FineImageOptions {
  fetch?: typeof fetch;
  decode?: ImageWindowLoaderOptions['decode'];
  createCanvas?: (width: number, height: number) => HTMLCanvasElement;
  now?: () => number;
}

/** Largest window and canvas one call may ask for. */
export const FINE_IMAGE_LIMITS = { degrees: 16, pixels: 1024 } as const;

const ROOT = 'https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/';
const METADATA = 'https://gibs.earthdata.nasa.gov/layer-metadata/v1.0/';
const ACKNOWLEDGEMENT = "We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS). Imagery courtesy of NASA; use does not imply NASA endorsement.";

interface Layer {
  id: string;
  time: string;
  matrix: string;
  extension: 'jpeg' | 'png';
  pyramid: GeographicPyramid;
  noDataUniformGray?: number;
  noDataMaxChannel?: number;
  credit: (date: string) => string;
}

// GIBS EPSG:4326 matrices: 512 px tiles, level 0 = 288° wide, each level halves it (level 11 = 0.140625°).
const LAYERS: Record<FineImageMode, Layer> = {
  day: {
    id: 'Landsat_WELD_CorrectedReflectance_TrueColor_Global_Annual',
    time: '2000-12-01',
    matrix: '31.25m',
    extension: 'jpeg',
    pyramid: { tilePixels: 512, level0Degrees: 288, maxLevel: 11 },
    // JPEG has no alpha. GIBS answers 200 with a uniform 512x512 JPEG (4723 bytes) for tiles without data: black over the
    // ocean (checked 2026-12-17 at 0°N 30°W, levels 6-11), white over e.g. interior Greenland. Fill that touches real data
    // can carry JPEG noise in black areas. Preserve snow and ice on mixed tiles, including saturated pixels.
    noDataUniformGray: 255,
    noDataMaxChannel: 2,
    credit: date => `Landsat WELD annual true-colour surface reflectance (NASA GWELDYR V031, 30 m, annual composite dated ${date}), served by NASA GIBS. ${ACKNOWLEDGEMENT}`,
  },
  night: {
    id: 'VIIRS_Night_Lights',
    time: '2016-01-01',
    matrix: '500m',
    extension: 'png',
    pyramid: { tilePixels: 512, level0Degrees: 288, maxLevel: 7 },
    credit: date => `Black Marble nighttime lights only (Suomi NPP VIIRS, annual composite dated ${date}, via NASA Earth Observatory), served by NASA GIBS. Tone-mapped display layer, not calibrated radiance. ${ACKNOWLEDGEMENT}`,
  },
};

function sourceOf(layer: Layer): ImageWindowSource {
  return {
    id: layer.id,
    pyramid: layer.pyramid,
    time: layer.time,
    timeHeader: 'layer-time-actual',
    noDataUniformGray: layer.noDataUniformGray,
    noDataMaxChannel: layer.noDataMaxChannel,
    tileUrl: (level, row, column) => `${ROOT}${layer.id}/default/${layer.time}/${layer.matrix}/${level}/${row}/${column}.${layer.extension}`,
  };
}

function check(bounds: FineImageBounds, width: number, height: number, mode: FineImageMode) {
  if (mode !== 'day' && mode !== 'night') throw new RangeError('mode must be "day" or "night"');
  if (!bounds || bounds.length !== 4) throw new RangeError('bounds must be [west, south, east, north]');
  const [west, south, east, north] = bounds;
  if (![west, south, east, north].every(Number.isFinite)) throw new RangeError('bounds must be finite');
  if (east - west > FINE_IMAGE_LIMITS.degrees || north - south > FINE_IMAGE_LIMITS.degrees) throw new RangeError(`The window may span at most ${FINE_IMAGE_LIMITS.degrees} degrees`);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > FINE_IMAGE_LIMITS.pixels || height > FINE_IMAGE_LIMITS.pixels) {
    throw new RangeError(`width and height must be integers within 1..${FINE_IMAGE_LIMITS.pixels}`);
  }
}

export function createFineImage(options: FineImageOptions = {}): FineImage {
  const loaders = new Map<FineImageMode, ImageWindowLoader>();
  let disposed = false;
  const loaderFor = (mode: FineImageMode) => {
    let loader = loaders.get(mode);
    if (!loader) {
      // Per layer: 4 requests at once, 25 tiles per window, 100 network tiles per minute, 48 MiB of decoded tiles.
      loader = createImageWindowLoader(sourceOf(LAYERS[mode]), { fetch: options.fetch, decode: options.decode, now: options.now, concurrency: 4, maxTiles: 25, timeoutMs: 15000 });
      loaders.set(mode, loader);
    }
    return loader;
  };
  return {
    async load(bounds, width, height, mode, signal) {
      if (disposed) throw new ImageWindowError('disposed', 'The fine image source was disposed');
      check(bounds, width, height, mode);
      signal?.throwIfAborted();
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new ImageWindowError('unavailable', 'The browser is offline');
      const layer = LAYERS[mode];
      const result = await loaderFor(mode).load({ bounds, width, height, signal });
      return {
        image: imageWindowToCanvas(result, options.createCanvas),
        credit: layer.credit(result.date),
        sourceUrl: `${METADATA}${layer.id}.json`,
        metres: result.metres,
        date: result.date,
        coverage: result.coverage,
      };
    },
    dispose() {
      disposed = true;
      for (const loader of loaders.values()) loader.dispose();
      loaders.clear();
    },
  };
}
