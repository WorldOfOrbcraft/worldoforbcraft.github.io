// Real-Chromium acceptance of the physical forces on the Earth site: the WebGL 2 globe shader and the Canvas Earth
// fallback must show only simulated ground, wet/dry change, heat and cloud transport (no hit patterns), agree with each
// other on the same ETOPO view and event list, stay still when the field rests, and return to the start on undo/reset.
//
//   rtk bun run build                                  # only needed for --app
//   rtk proxy node tools/verify-force-physics.mjs [--gpu] [--swift] [--canvas] [--app] [--fixture] [--only=name]
//     [--sabotage=flip|off]       negative control: the renderer gets a reversed or empty shoreline (must FAIL)
//     [--harness-root=<dir>]      build the fixture from an isolated copy (src/, tools/) such as a mutant (must FAIL)
// Shore acceptance is a same-place, same-light ablation of the shoreline flag against local natural land/sea colours,
// plus known-bed/known-level banks; Δ(blue−red) is reported as a diagnostic only. See docs/shore-verification.md.
//
// No flag: every backend for the fixture and the app. --gpu: hardware ANGLE D3D11; --swift: SwiftShader (software);
// --canvas: --disable-webgl (the site falls back to Canvas Earth). --fixture/--app limit the part that runs.
// Files are served by request interception from this checkout (no port, no network). Output: .local/verify-force-physics/runs/.
import {chromium} from '../../orbcraft/node_modules/playwright/index.mjs'
import {execFileSync} from 'node:child_process'
import {checkResults} from './force-physics/acceptance.mjs'
import {mkdir, writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {FLAGS, origin, serve} from './force-physics/local-origin.mjs'

const opt = f => process.argv.includes('--' + f)
const stamp = new Date().toISOString().replace(/[.:]/g, '-')
const OUT = process.argv.find(a => a.startsWith('--out='))?.slice(6)
const folder = OUT ? resolve(OUT, stamp) : resolve('.local', 'verify-force-physics', 'runs', stamp)
await mkdir(folder, {recursive: true})
const chosen = Object.keys(FLAGS).filter(opt)
const modes = chosen.length ? chosen : Object.keys(FLAGS)
const parts = opt('app') || opt('fixture') ? ['fixture', 'app'].filter(opt) : ['fixture', 'app']

const SABOTAGE = process.argv.find(a => a.startsWith('--sabotage='))?.slice(11) ?? ''
if (!['', 'flip', 'off'].includes(SABOTAGE)) throw new Error('Unknown --sabotage ' + SABOTAGE)
const HARNESS_ROOT = process.argv.find(a => a.startsWith('--harness-root='))?.slice(15)
const harness = parts.includes('fixture')
  ? execFileSync('bun', ['tools/force-physics/build.ts'], {maxBuffer: 16 * 1024 * 1024, windowsHide: true, cwd: HARNESS_ROOT ? resolve(HARNESS_ROOT) : undefined})
  : null
const save = (name, dataUrl) => writeFile(resolve(folder, name + '.png'), Buffer.from(dataUrl.split(',')[1], 'base64'))

// Coastal and open-sea cases on the real ETOPO bed. Events are the library's gesture events as the site emits them.
const ONLY = process.argv.find(a => a.startsWith('--only='))?.slice(7)
const ALL_SCENARIOS = [
  {name: 'tsunami-bengal', lon: 90, lat: 20.5, steps: 120, events: [{kind: 'tsunami', lon: 90, lat: 19, radiusDeg: 3, strength: 1, bearingDeg: 0}]},
  {name: 'impact-northsea', lon: 4, lat: 53, steps: 90, events: [{kind: 'impact', lon: 3.2, lat: 53.6, radiusDeg: 2.5, strength: 1}]},
  {name: 'tsunami-fiji-antimeridian', lon: 179.5, lat: -17.5, steps: 120, events: [{kind: 'tsunami', lon: -179.6, lat: -19, radiusDeg: 3, strength: 1, bearingDeg: 300}]},
  {name: 'storm-atlantic-clouds', lon: -45, lat: 22, steps: 90, clouds: 1, events: [{kind: 'storm', lon: -45, lat: 22, radiusDeg: 9, strength: 1, spin: 1}]},
  {name: 'volcano-iceland-heat', lon: -19, lat: 64, steps: 45, events: [{kind: 'volcano', lon: -19, lat: 64.4, radiusDeg: 3, strength: 1}]},
]

ALL_SCENARIOS.push(
  // Experiments: the Fiji wave with the sun 70° away (no glint on screen) and unlit, to separate glint from shading.
  {name: 'fiji-sun-away', lon: 179.5, lat: -17.5, steps: 120, view: {sun: [-110, -17.5]}, events: ALL_SCENARIOS[2].events, experiment: true},
  {name: 'fiji-unlit', lon: 179.5, lat: -17.5, steps: 120, view: {lighting: false}, events: ALL_SCENARIOS[2].events, experiment: true})
const SCENARIOS = ALL_SCENARIOS.filter(s => ONLY ? s.name.includes(ONLY) : !s.experiment)
if (parts.includes('fixture') && !SCENARIOS.length) throw new Error('Unrecognised scenario filter: ' + ONLY)
async function fixture(browser, mode) {
  const context = await browser.newContext({viewport: {width: 820, height: 1250}, deviceScaleFactor: 1})
  const log = {external: [], errors: []}
  await serve(context, log, harness)
  const page = await context.newPage()
  page.on('pageerror', e => log.errors.push(String(e)))
  page.on('console', m => { if (m.type() === 'error') log.errors.push(m.text().slice(0, 300)) })
  try {
    await page.goto(origin + '__fixture.html')
    await page.waitForFunction(() => window.fxReady, null, {timeout: 30000})
    const info = await page.evaluate(m => window.fx.init(m), SABOTAGE)
    console.log(mode, 'fixture', JSON.stringify(info))
    const result = {mode, info, scenarios: [], log, sabotage: SABOTAGE || undefined, harnessRoot: HARNESS_ROOT}
    for (const s of SCENARIOS) {
      const {out, images} = await page.evaluate(s => window.fx.scenario(s), s)
      for (const [k, url] of Object.entries(images)) await save(`${mode}-${s.name}-${k}`, url)
      result.scenarios.push(out)
      console.log(mode, s.name, summarise(out))
    }
    result.cost = await page.evaluate(() => window.fx.frameCost(90, 19))
    result.warnings = await page.evaluate(() => window.fx.warnings())
    result.glError = await page.evaluate(() => window.fx.glError())
    console.log(mode, 'frame cost', JSON.stringify(result.cost))
    return result
  } finally { await context.close() }
}

function summarise(out) {
  const parts = [`shore=${out.shore?.count ?? '-'}`, `heat=${out.maxHeat}`, `transport=${out.transportRevision}`]
  for (const [k, v] of Object.entries(out.views)) {
    const bits = []
    for (const b of ['G', 'C']) if (v[b]) {
      const e = v[b]
      const na = x => x ? Object.entries(x.notAdjudicable).filter(([, n]) => n).map(([k, n]) => k + ' ' + n).join(',') : ''
      bits.push(`${b}:chg ${e.changed} unexp ${e.unexplained}` + (e.shore ? ` shore agree ${e.shore.agree} wrong ${e.shore.wrong} flat ${e.shore.flat} n/a[${na(e.shore)}]` : '') +
        (e.shoreWithMask ? ` +mask agree ${e.shoreWithMask.agree} wrong ${e.shoreWithMask.wrong} n/a[${na(e.shoreWithMask)}]` : '') +
        (e.diagnosticBlueMinusRed ? ` (B−R diag ${e.diagnosticBlueMinusRed.agree}/${e.diagnosticBlueMinusRed.wrong})` : '') +
        (e.stillDiff ? ` still ${e.stillDiff.pixels}` : '') + (e.offsetFromShoreDeg != null ? ` off ${e.offsetFromShoreDeg}°` : ''))
    }
    if (v.cross) bits.push(`iou ${v.cross.iou} Δc ${v.cross.centroidDeg}°` + (v.cross.shoreSign ? ` sign ${v.cross.shoreSign.same}/${v.cross.shoreSign.both}` : ''))
    parts.push(`[${k}] ` + bits.join(' | '))
  }
  parts.push('undo ' + JSON.stringify(out.undo), 'reset ' + JSON.stringify(out.reset))
  return parts.join('\n   ')
}

// ── the real app: same build the site serves ────────────────────────────────────────────────────────────────────────
async function app(browser, mode) {
  const context = await browser.newContext({viewport: {width: 1280, height: 800}, deviceScaleFactor: 1, locale: 'en-US'})
  const log = {external: [], errors: []}
  await serve(context, log, harness)
  await context.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = '.vfp-map-only body *{visibility:hidden!important}.vfp-map-only #sky,.vfp-map-only #earth,.vfp-map-only canvas{visibility:visible!important}'; document.head.append(st) })
    const raf = window.requestAnimationFrame.bind(window)
    window.__frames = []
    window.requestAnimationFrame = cb => raf(t => { window.__frames.push(t); cb(t) })
  })
  const page = await context.newPage()
  const helper = await context.newPage()
  page.on('pageerror', e => log.errors.push(String(e)))
  page.on('console', m => { if (m.type() === 'error') log.errors.push(m.text().slice(0, 300)) })
  page.setDefaultTimeout(30000)
  const res = {mode, log}
  const wait = ms => page.waitForTimeout(ms)
  const shot = async name => {
    await page.evaluate(() => document.documentElement.classList.add('vfp-map-only'))
    const b = await page.screenshot({animations: 'disabled'})
    await page.evaluate(() => document.documentElement.classList.remove('vfp-map-only'))
    await writeFile(resolve(folder, `${mode}-app-${name}.png`), b); return b.toString('base64') }
  // Pixel diff of two screenshots in a helper page: changed count, centroid and bounding box (map area only).
  const diff = (a, b, thr = 10) => helper.evaluate(async ([a, b, thr]) => {
    const load = async s => { const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()); const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d'); x.drawImage(bm, 0, 0); return x.getImageData(0, 0, bm.width, bm.height) }
    const A = await load(a), B = await load(b)
    let n = 0, sx = 0, sy = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, max = 0
    for (let i = 0; i < A.data.length; i += 4) {
      const e = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2]))
      if (e > max) max = e
      if (e <= thr) continue
      const p = i / 4, x = p % A.width, y = Math.floor(p / A.width)
      n++; sx += x; sy += y; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y)
    }
    return {pixels: n, max, centroid: n ? [+(sx / n).toFixed(1), +(sy / n).toFixed(1)] : null, bbox: n ? [x0, y0, x1, y1] : null}
  }, [a, b, thr])
  const frames = async ms => { await page.evaluate(() => { window.__frames.length = 0 }); await wait(ms); return page.evaluate(() => window.__frames.slice()) }
  const intervals = f => { const d = f.slice(1).map((t, i) => t - f[i]).sort((a, b) => a - b); return d.length ? {frames: f.length, medianMs: +d[d.length >> 1].toFixed(1), p90Ms: +d[Math.floor(d.length * .9)].toFixed(1)} : {frames: f.length} }
  try {
    const t = Date.UTC(2026, 2, 20, 6) // sun over the Bay of Bengal
    await page.goto(origin + `#lang=en&lon=90&lat=20&z=3.4&map=orthographic&mode=natural&clouds=0.00&sea=0&t=${t}`)
    await page.locator('#loading').waitFor({state: 'hidden'})
    await page.waitForFunction(() => !document.querySelector('#quality')?.classList.contains('loading'), null, {timeout: 40000})
    await page.mouse.move(5, 795) // the hint dims after a while; keep the cursor off the globe
    await wait(3500)
    res.renderer = await page.evaluate(() => ({canvas: document.querySelector('canvas')?.getContext ? [...document.querySelectorAll('canvas')].map(c => c.id || c.className).join(',') : '',
      webglPage: !!document.createElement('canvas').getContext('webgl2')}))
    const idle0 = intervals(await frames(1500))
    const s0 = await shot('0-base'); await wait(1200); const s0b = await shot('0-base-later')
    res.idleBefore = {raf: idle0, diff: await diff(s0, s0b, 0)}
    const {width: W, height: H} = page.viewportSize(), cx = W / 2, cy = H / 2
    // cast a northward tsunami flick from the open bay toward the delta
    await page.locator('#forces').click()
    await page.locator('[data-power=tsunami]').click()
    await page.mouse.move(cx, cy + 90); await page.mouse.down()
    for (let i = 1; i <= 8; i++) await page.mouse.move(cx, cy + 90 - i * 12)
    await page.mouse.up()
    await page.locator('#release').click().catch(() => {})
    await page.mouse.move(5, 795)
    const live = intervals(await frames(2000))
    const s1 = await shot('1-during')
    // settle: no more animation frames
    const t0 = Date.now(); let settled = null
    while (Date.now() - t0 < 30000) { const f = await frames(1000); if (f.length <= 1) { settled = Date.now() - t0; break } }
    res.cast = {liveRaf: live, settledAfterMs: settled, waitedMs: Date.now() - t0}
    const s2 = await shot('2-settled'); await wait(1500); const s2b = await shot('2-settled-later')
    res.cast.duringVsBase = await diff(s0, s1); res.cast.settledVsBase = await diff(s0, s2); res.cast.stillAfterSettle = await diff(s2, s2b, 0)
    res.cast.rafAfterSettle = intervals(await frames(1500))
    // undo returns to the start; then cast again and reset
    await page.locator('#forces').click()
    const undoEnabled = await page.locator('#undo').isEnabled()
    await page.locator('#undo').click(); await page.locator('#hide-forces').click().catch(() => {})
    await page.mouse.move(5, 795); await wait(2500)
    res.undo = {enabled: undoEnabled, vsBase: await diff(s0, await shot('3-undo'))}
    await page.locator('#forces').click(); await page.locator('[data-power=impact]').click()
    await page.mouse.click(cx + 40, cy + 60)
    await page.locator('#release').click().catch(() => {})
    await wait(1500)
    await page.locator('#forces').click(); await page.locator('#reset').click(); await page.locator('#hide-forces').click().catch(() => {})
    await page.mouse.move(5, 795); await wait(2500)
    res.reset = {vsBase: await diff(s0, await shot('4-reset')), raf: intervals(await frames(1500))}
    // storm with clouds on: clouds should be carried by the wind
    await page.goto(origin + `#lang=en&lon=-45&lat=22&z=3.2&map=orthographic&mode=natural&clouds=1.00&sea=0&t=${Date.UTC(2026, 2, 20, 15)}`)
    await page.locator('#loading').waitFor({state: 'hidden'})
    await page.waitForFunction(() => !document.querySelector('#quality')?.classList.contains('loading'), null, {timeout: 40000})
    await page.mouse.move(5, 795); await wait(3500)
    const c0 = await shot('5-clouds-base')
    await page.keyboard.down('q')
    await page.mouse.move(cx + 70, cy); await page.mouse.down()
    for (let i = 1; i <= 24; i++) await page.mouse.move(cx + 70 * Math.cos(i * Math.PI / 12), cy + 70 * Math.sin(i * Math.PI / 12))
    await page.mouse.up(); await page.keyboard.up('q'); await page.mouse.move(5, 795)
    const stormLive = intervals(await frames(2000))
    const c1 = await shot('5-clouds-storm')
    res.storm = {liveRaf: stormLive, vsBase: await diff(c0, c1)}
    return res
  } finally { await context.close() }
}

const report = {stamp, folder, runs: []}
try {
  for (const mode of modes) {
    const browser = await chromium.launch({headless: true, args: FLAGS[mode]})
    try {
      const gpuInfo = await (async () => { const p = await browser.newPage(); try { return await p.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); const e = g?.getExtension('WEBGL_debug_renderer_info'); return g ? (e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'webgl2') : 'no webgl2' }) } finally { await p.close() } })()
      console.log('==', mode, gpuInfo)
      const run = {mode, gpuInfo}
      if (parts.includes('fixture')) run.fixture = await fixture(browser, mode).catch(e => ({error: String(e.stack ?? e)}))
      if (parts.includes('app')) { run.app = await app(browser, mode).catch(e => ({error: String(e.stack ?? e)})); console.log(mode, 'app', JSON.stringify(run.app)) }
      run.failures = checkResults(run)
      if (run.failures.length) {
        console.error(mode, run.failures.join('\n'))
        process.exitCode = 1
      }
      report.runs.push(run)
    } finally { await browser.close() }
  }
} finally {
  await writeFile(resolve(folder, 'report.json'), JSON.stringify(report, null, 1))
  console.log('report', resolve(folder, 'report.json'))
}
