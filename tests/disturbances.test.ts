import {expect,test} from 'bun:test'
import {disturbances, forceBed, transportOf, type ForceGestureEvent} from '../src/disturbances'

const hit:ForceGestureEvent={kind:'impact',lon:-5,lat:37,radiusDeg:9,strength:.8}
const lift:ForceGestureEvent={...hit,kind:'uplift',lon:105}

test('an impact changes the ground at once: no flight, no overlay',()=>{
  const d=disturbances()
  d.add(hit)
  expect(d.field.sample(-5,37)?.heightDelta).toBeLessThan(0)
  expect('overlay' in d).toBeFalse()
  d.undo()
  expect(d.count).toBe(0)
  expect(d.field.sample(-5,37)?.heightDelta).toBe(0)
})

for(const costMs of [1,250])test('the DEM arriving and a later undo keep the remaining gestures at '+costMs+' ms per step',()=>{
  // The real wall clock may spread one slow step over several frames. Exercise
  // both schedules on the same input, even on an unloaded machine.
  let now=0
  const d=disturbances({now:()=>now+=costMs})
  d.add(hit);d.step(.2)
  d.base(new Int16Array(1024*512).fill(10))
  expect(d.busy).toBe(costMs===250)
  if(d.busy){
    expect(d.field.width).toBe(384)
    d.work(Infinity)
    expect(d.busy).toBeFalse()
  }
  expect(d.field.width).toBe(512)
  expect(d.field.sample(-5,37)?.heightDelta).toBeLessThan(0)
  d.begin();d.add(lift);d.add({...lift,lon:106})
  expect(d.count).toBe(2)
  expect(d.field.sample(105,37)?.heightDelta).toBeGreaterThan(0)
  d.undo()
  expect(d.field.sample(105,37)?.heightDelta).toBe(0)
  expect(d.field.sample(-5,37)?.heightDelta).toBeLessThan(0)
  d.step(NaN);d.step(-1)
  d.clear()
  expect(d.active).toBeFalse()
  expect(d.count).toBe(0)
  expect(d.field.sample(-5,37)?.heightDelta).toBe(0)
  expect(()=>d.base(new Int16Array(128))).toThrow(RangeError)
})

test('a preview switch does not split the current stroke or mutate events',()=>{
  const d=disturbances()
  const e=Object.freeze({...lift})
  d.add(e);d.base(new Int16Array(1024*512));d.add(e)
  expect(d.count).toBe(1)
  d.undo()
  expect(d.count).toBe(0)
  expect(d.active).toBeFalse()
})

test('the force bed averages 2 × 2 overview cells, voids left out of the mean, and leaves the input alone',()=>{
  const h=new Int16Array(1024*512)
  h[0]=100;h[1]=200;h[1024]=300;h[1025]=-32768
  h[2]=-4000;h[3]=-4000;h[1026]=-4000;h[1027]=-4000
  const copy=h.slice()
  const bed=forceBed(h)
  expect(bed.length).toBe(512*256)
  expect(bed[0]).toBeCloseTo(200,3)
  expect(bed[1]).toBeCloseTo(-4000,3)
  expect(h).toEqual(copy)
})

test('a field without transport reads as none, and a mismatched one is refused',()=>{
  expect(transportOf(undefined)).toBeUndefined()
  const d=disturbances()
  const t=d.transport
  if(t){
    // The library's advected field: one back-trace per cell, and still air stays at rest.
    expect(t.east.length).toBe(d.field.width*d.field.height)
    expect(t.east.every(x=>x===0)).toBeTrue()
    const before=t.revision
    d.add({kind:'storm',lon:-40,lat:20,radiusDeg:8,strength:1,spin:1})
    for(let i=0;i<30;i++)d.step(1/30)
    const after=d.transport!
    expect(after.revision).not.toBe(before)
    let moved=0
    for(let i=0;i<after.east.length;i++)if(after.east[i]!==0||after.north[i]!==0)moved++
    expect(moved).toBeGreaterThan(0)
    d.clear()
  }
})

test('a late overview and an undo keep each stroke at its own age instead of restarting it',()=>{
  const sea=new Int16Array(1024*512).fill(-4000)
  const wave:ForceGestureEvent={kind:'tsunami',lon:0,lat:0,radiusDeg:6,strength:1,bearingDeg:90}
  const run=(late:boolean)=>{
    const d=disturbances({frameMs:0,syncMs:0})
    if(!late)d.base(sea)
    d.add(wave)
    for(let i=0;i<6;i++){if(late&&i===3)d.base(sea);d.step(1/30)}
    d.begin();d.add({...lift,lon:60,lat:0})
    for(let i=0;i<4;i++)d.step(1/30)
    return d
  }
  const early=run(false),late=run(true)
  expect(late.history().replay).toBeFalse()
  expect(late.field.width).toBe(512)
  expect(Bun.hash(late.field.wave)).toBe(Bun.hash(early.field.wave))
  // Undo: back to the moment the uplift began (six steps of the tsunami), not to its start.
  const ref=disturbances({frameMs:0,syncMs:0});ref.base(sea);ref.add(wave)
  for(let i=0;i<6;i++)ref.step(1/30)
  late.undo()
  expect(late.history().replay).toBeFalse()
  expect(Bun.hash(late.field.wave)).toBe(Bun.hash(ref.field.wave))
  expect(late.field.sample(60,0)?.heightDelta).toBe(0)
})
