import {readFile} from 'node:fs/promises'
import {resolve, sep, extname} from 'node:path'

export const root = resolve('.'), origin = 'https://worldoforbcraft.github.io/'
export const FLAGS = {
  gpu: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
  swift: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  canvas: ['--disable-webgl', '--disable-webgl2'],
}
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg',
  '.json': 'application/json', '.geojson': 'application/geo+json', '.png': 'image/png', '.gz': 'application/gzip', '.txt': 'text/plain'}
const FIXTURE_HTML = '<!doctype html><meta charset=utf-8><body style="margin:0;background:#000"><script type="module" src="/__fixture.js"></script>'
export async function serve(context, log, harness) {
  // Everything outside this checkout is refused: the run is local only.
  await context.route('**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith(origin)) { log.external.push(url); return route.abort() }
    const path = decodeURIComponent(new URL(url).pathname.slice(1)) || 'index.html'
    if (path === '__fixture.html') return route.fulfill({contentType: 'text/html', body: FIXTURE_HTML})
    if (path === '__fixture.js' && harness) return route.fulfill({contentType: 'text/javascript', body: harness})
    const file = resolve(path)
    if (!file.startsWith(root + sep)) return route.abort()
    try { await route.fulfill({contentType: TYPES[extname(file)] ?? 'application/octet-stream', body: await readFile(file)}) }
    catch { await route.fulfill({status: 404, body: path}).catch(() => {}) }
  })
}
