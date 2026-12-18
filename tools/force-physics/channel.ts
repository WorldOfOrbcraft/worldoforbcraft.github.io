import {createForceChannel, type ForceFrame} from '@dajiaohuang/orbcraft/simulation/forces'
import {earthHistory, forceBed} from '../../src/disturbances'

const overview = async () => forceBed(new Int16Array(await (await fetch('/assets/elevation/overview.i16')).arrayBuffer()))

function identical(a: ForceFrame, b: ForceFrame) {
  let bytes = 0
  function check(x: Float32Array | undefined, y: Float32Array | undefined, name: string) {
    if (!x && !y) return
    if (!x || !y || x.length !== y.length || !x.length) throw Error('Missing ' + name)
    const u = new Uint32Array(x.buffer, x.byteOffset, x.length), v = new Uint32Array(y.buffer, y.byteOffset, y.length)
    for (let i = 0; i < x.length; i++) if (u[i] !== v[i]) throw Error(name + '[' + i + ']: ' + x[i] + ' vs ' + y[i])
    bytes += x.byteLength
  }
  if (!a.waterSpeedMps || !a.waterJumpMps) throw Error('Ocean frame lacks current diagnostics')
  for (const k of ['heat','heightDelta','wave','windEast','windNorth','shake','water','waterSpeedMps','waterJumpMps',
    'groundElevationM','waterDatumM'] as const) check(a[k], b[k], k)
  check(a.shoreline?.cells, b.shoreline?.cells, 'shore')
  check(a.transport?.east, b.transport?.east, 'east')
  check(a.transport?.north, b.transport?.north, 'north')
  return bytes
}

async function parity() {
  const bed = await overview()
  let notify = () => {}, failures = 0, bytes = 0, frames = 0, sent = 0, full = 0
  const w = createForceChannel({
    create: earthHistory,
    worker() {
      const worker = new Worker('/app/force-worker.js', {type:'module'})
      let planeCount = 0
      worker.addEventListener('message', ({data}) => {
        const p = data?.data?.packet
        if (!p) return
        sent += (Object.values(p.planes) as Float32Array[]).reduce((n,a) => n + a.byteLength, 0)
        if (p.reset) planeCount = Object.keys(p.planes).length
        full += planeCount * p.width * p.height * 4
      })
      return worker
    },
    wake() {notify()}, onFailure() {failures++},
  })
  const local = createForceChannel({create: earthHistory, wake() {}})
  try {
    for (let i = 0; i < 38; i++) {
      const ready = new Promise<void>(resolve => {notify = resolve})
      for (const c of [w,local]) {
        if (i === 0) c.add({kind:'tsunami',lon:90,lat:17.5,radiusDeg:3,bearingDeg:0,strength:1})
        if (i === 2) {c.begin(); c.add({kind:'storm',lon:-45,lat:22,radiusDeg:9,strength:1,spin:1})}
        if (i === 5) c.base(bed)
        if (i === 12 || i === 14) {
          c.begin()
          c.add({kind:i === 12 ? 'impact' : 'volcano',lon:3.2,lat:53.6,radiusDeg:2.5,strength:1})
        }
        if (i === 17 || i === 19 || i === 21) c.undo()
        c.tick((1 + i % 3) / 90)
      }
      await ready
      if (w.backend !== 'worker' || w.count !== local.count) throw Error('Unexpected history state')
      // A wall-clock budget changes when the intermediate replacement is complete.
      if (!w.busy && !local.busy) {
        bytes += identical(w.field!, local.field!)
        frames++
      }
    }
    if (w.busy || local.busy || frames < 15 || failures || !sent || sent >= full) throw Error('Incomplete field verification')
    const result = {frames, bytes, sent, full, count: w.count, width: w.field!.width}
    w.tick(.02); w.clear()
    await new Promise(resolve => setTimeout(resolve, 100))
    if (w.active || w.field || failures) throw Error('Reset accepted an obsolete frame')
    return result
  } finally {w.dispose(); local.dispose()}
}

Object.assign(window, {parity})
