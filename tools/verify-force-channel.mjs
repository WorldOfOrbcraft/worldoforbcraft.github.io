// After bun run build, check the published worker against the local integrator and
// measure a real pan during an impact. All requests are intercepted in this checkout.
import {chromium} from '../../orbcraft/node_modules/playwright/index.mjs'
import {execFileSync} from 'node:child_process'
import {mkdir, writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {FLAGS, origin, serve} from './force-physics/local-origin.mjs'

const mode = process.argv.includes('--canvas') ? 'canvas' : process.argv.includes('--swift') ? 'swift' : 'gpu'
const only = process.argv.includes('--parity')
const folder = resolve('.local/verify-force-physics/channel', new Date().toISOString().replace(/[.:]/g, '-'))
const fixture = execFileSync('bun', ['tools/force-physics/build.ts','--channel'], {maxBuffer:16*1024*1024, windowsHide:true})
await mkdir(folder, {recursive:true})
const browser = await chromium.launch({headless:true, args:FLAGS[mode]})
async function run(kind) {
  const context = await browser.newContext({viewport:{width:1280,height:800},deviceScaleFactor:1})
  const log = {external:[], errors:[]}
  await serve(context, log, fixture)
  const page = await context.newPage()
  page.on('pageerror', error => log.errors.push(String(error)))
  try {
    if (kind === 'parity') {
      await page.goto(origin + '__fixture.html')
      await page.waitForFunction(() => !!window.parity)
      return await page.evaluate(() => window.parity())
    }
    await page.addInitScript(disable => {
      const stats = window.framesInfo = {started:0, replies:0, elapsed:0, deliveries:[], released:0}
      if (disable) {
        Object.defineProperty(window, 'Worker', {value:undefined})
        return
      }
      window.Worker = class extends Worker {
        constructor(url, options) {
          super(url, options)
          this.forces = String(url).includes('force-worker')
          if (!this.forces) return
          stats.started++
          this.addEventListener('message', ({data}) => {
            if (!data?.data?.packet) return
            stats.replies++
            stats.deliveries.push(performance.now())
          })
        }
        postMessage(m, ...args) {
          if (this.forces) stats.elapsed += m.dt || 0
          super.postMessage(m,...args)
        }
        terminate() {if (this.forces) stats.released++; super.terminate()}
      }
    }, kind === 'local')
    await page.goto(origin + '#lang=en&lon=3.2&lat=53.6&z=3&map=orthographic&mode=natural&clouds=0.75&sea=0&t=1773986400000')
    await page.locator('#loading').waitFor({state:'hidden'})
    await page.waitForFunction(() => !document.querySelector('#quality').classList.contains('loading'),null,{timeout:50000})
    await page.waitForTimeout(1400)
    assert.equal(await page.evaluate(() => window.framesInfo.started), 0)
    await page.locator('#forces').click()
    await page.locator('[data-power=impact]').click()
    await page.mouse.click(640,400)
    await page.locator('#release').click()
    if (kind === 'worker') await page.waitForFunction(() => window.framesInfo.replies >= 2, null, {timeout:15000})
    await page.waitForTimeout(750)
    await page.mouse.move(640,400); await page.mouse.down()
    const result = await page.evaluate(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
      const el = document.querySelector('#input')
      const start = await frame(), elapsed = window.framesInfo.elapsed, samples = []
      let t = start, last = t, captured = false
      do {
        el.dispatchEvent(new PointerEvent('pointermove', {
          bubbles:true, pointerId:1, pointerType:'mouse', buttons:1, isPrimary:true,
          clientX:640+Math.sin((t-start)/390)*124,clientY:400+Math.sin((t-start)/240)*26,
        }))
        if (el.hasPointerCapture(1)) captured = true
        t = await frame()
        samples.push(t - last); last = t
      } while (t - start < 3200)
      const dt = window.framesInfo.elapsed - elapsed
      const sorted = samples.sort((a,b)=>a-b)
      const at = p => +sorted[Math.floor(p*(sorted.length-1))].toFixed(1)
      const replies = window.framesInfo.deliveries.filter(t=>t>=start).length
      return {captured,frames:sorted.length,p50:at(.50),p95:at(.95),worst:at(1),
        over50:sorted.filter(n => n>50.1).length,workerUpdates:replies,workerSeconds:+dt.toFixed(3)}
    })
    await page.mouse.up()
    assert.ok(result.captured)
    await page.locator('#forces').click()
    assert.ok(await page.locator('#reset').isEnabled())
    await page.locator('#reset').click()
    if (kind === 'worker') {
      assert.ok(result.workerUpdates > 0)
      assert.equal(await page.evaluate(() => window.framesInfo.released), 1)
    }
    return result
  } finally {
    await context.close()
    assert.deepEqual(log.errors, [])
    assert.deepEqual(log.external, [])
  }
}
const report = {mode}
try {
  for (const kind of only ? ['parity'] : ['parity','worker','local']) {
    report[kind] = await run(kind)
    console.log(kind, JSON.stringify(report[kind]))
  }
} finally {
  await browser.close()
  await writeFile(resolve(folder, 'channel.json'), JSON.stringify(report, null, 2))
  console.log(folder)
}
