import { expect, test } from 'bun:test';
import { copernicusName, createFineElevation, etopoName, FINE_MISSING, FINE_SOURCES, fineElevationLayers, gebcoName } from '../src/fineElevation';

test('tile names follow each archive', () => {
  expect(copernicusName(7, 46, 10)).toBe('Copernicus_DSM_10_N46_00_E007_00_DEM');
  expect(copernicusName(-1, -1, 30)).toBe('Copernicus_DSM_30_S01_00_W001_00_DEM');
  expect(etopoName(0, 45)).toBe('ETOPO_2022_v1_15s_N60E000_surface.tif');
  expect(etopoName(-180, -90)).toBe('ETOPO_2022_v1_15s_S75W180_surface.tif');
  expect(gebcoName(-90, 0)).toBe('gebco_2023_n90.0_s0.0_w-90.0_e0.0.tif');
});

test('layers: sea floor base then Copernicus land, each with a fallback and an honest datum', () => {
  const [sea, land] = fineElevationLayers();
  expect([sea.id, sea.fallback?.id, land.id, land.fallback?.id]).toEqual(['etopo-2022-15s', 'gebco-2023', 'copernicus-glo30', 'copernicus-glo90']);
  expect([sea.datum, sea.fallback?.datum, land.datum]).toEqual(['EGM2008', 'MSL', 'EGM2008']);
  expect(land.accept!(0, -40)).toBe(false);
  expect(land.accept!(0, 3)).toBe(true);
  expect(land.accept!(-30, -40)).toBe(true);
  expect(sea.tiles([179, -17, 180, -16]).map(tile => tile.url.split('/').pop())).toEqual(['ETOPO_2022_v1_15s_S15E165_surface.tif']);
  expect(land.tiles([-180, -17, -179.5, -16]).map(tile => tile.url.split('/').pop())).toEqual(['Copernicus_DSM_10_S17_00_W180_00_DEM.tif']);
  expect(sea.source).toBe(FINE_SOURCES.etopo);
});

test('offline: every cell missing, every source reported, nothing thrown; requests cross the antimeridian', async () => {
  const requested = new Set<string>();
  const fine = createFineElevation({ fetch: (async (input: RequestInfo | URL) => { requested.add(String(input).split('/').pop()!); throw new TypeError('Failed to fetch'); }) as typeof fetch });
  const result = await fine.load([179.5, -17, 180.5, -16], 64, 32, new AbortController().signal);
  expect(result.values.length).toBe(64 * 32);
  expect(result.values.every(Number.isNaN)).toBe(true);
  expect(result.sourceIndex.every(index => index === FINE_MISSING)).toBe(true);
  expect(result.missing).toBe(64 * 32);
  expect(result.sources).toEqual([]);
  expect(new Set(result.failures.map(failure => failure.layer))).toEqual(new Set(['etopo-2022-15s', 'gebco-2023', 'copernicus-glo30', 'copernicus-glo90']));
  for (const name of ['Copernicus_DSM_10_S17_00_E179_00_DEM.tif', 'Copernicus_DSM_10_S17_00_W180_00_DEM.tif', 'ETOPO_2022_v1_15s_S15E165_surface.tif', 'ETOPO_2022_v1_15s_S15W180_surface.tif']) {
    expect(requested.has(name)).toBe(true);
  }
});

test('rejects windows wider than 3° or larger than 1024 cells, and honours abort', async () => {
  const fine = createFineElevation({ fetch: (async () => new Response(null, { status: 404 })) as typeof fetch });
  const signal = new AbortController().signal;
  await expect(fine.load([0, 0, 3.5, 1], 16, 16, signal)).rejects.toThrow(RangeError);
  await expect(fine.load([0, 0, 1, 1], 2048, 16, signal)).rejects.toThrow(RangeError);
  const controller = new AbortController();
  controller.abort();
  await expect(fine.load([0, 0, 1, 1], 16, 16, controller.signal)).rejects.toHaveProperty('name', 'AbortError');
  const absent = await fine.load([-40, 40, -39, 41], 8, 8, signal);
  expect(absent.missing).toBe(64);
  expect(absent.failures).toEqual([]);
});
