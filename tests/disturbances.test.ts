import {expect,test} from 'bun:test'
import {disturbances} from '../src/disturbances'
import {impactDelay, type ForceGestureEvent} from '../src/effects'

const hit:ForceGestureEvent={kind:'impact',lon:-5,lat:37,radiusDeg:9,strength:.8}
const lift:ForceGestureEvent={...hit,kind:'uplift',lon:105}
test('a pending meteor survives a DEM arriving and a separate gesture being undone',()=>{
  const d=disturbances()
  d.add(hit);d.step(.2)
  d.base(new Int16Array(1024*512).fill(10))
  d.begin(); d.add(lift);d.add({...lift,lon:106})
  expect(d.count).toBe(2)
  expect(d.field.sample(105,37)?.heightDelta).toBeGreaterThan(0)
  d.undo()
  expect(d.overlay.count).toBe(1)
  expect(d.field.sample(105,37)?.heightDelta).toBe(0)
  d.step(NaN)
  d.step(impactDelay-.21)
  expect(d.field.sample(-5,37)?.heightDelta).toBe(0)
  d.step(.02)
  expect(d.field.sample(-5,37)?.heightDelta).toBeLessThan(0)
  d.clear()
  expect(d.active).toBeFalse()
  expect(d.count).toBe(0)
  expect(d.field.sample(-5,37)?.heightDelta).toBe(0)
})

test('undo before touchdown withdraws both the pending field and the overlay',()=>{
  const d=disturbances(true)
  d.add(hit);d.undo();d.step(1)
  expect(d.count).toBe(0)
  expect(d.active).toBeFalse()
  expect(d.field.sample(-5,37)?.heightDelta).toBe(0)
  expect(()=>d.base(new Int16Array(128))).toThrow(RangeError)
})
test('a preview switch does not split the current stroke or mutate events',()=>{
  const d=disturbances()
  const e=Object.freeze({...lift})
  d.add(e);d.base(new Int16Array(1024*512));d.add(e)
  expect(d.count).toBe(1)
  expect(d.overlay.count).toBe(2)
  d.undo()
  expect(d.count).toBe(0)
  expect(d.active).toBeFalse()
})
