import {createSurfaceTiles as createAtlas, fetchSurfaceTileSource} from '@dajiaohuang/orbcraft/gpu/surface-tiles'

export {surfaceTileShader} from '@dajiaohuang/orbcraft/gpu/surface-tiles'

export function createSurfaceTiles(gl: WebGL2RenderingContext, onChange: () => void) {
  const root = './assets/surface'
  return createAtlas(gl, {
    source: fetchSurfaceTileSource(root + '/manifest.json', (col, row) => root + '/tiles/' + col + '-' + row + '.jpg'),
    onChange,
  })
}
