import {expect,test} from 'bun:test'
import {disturbances,type ForceGestureEvent} from '../src/disturbances'

// The history itself is Orbcraft's createForceHistory (tests/unit/force-history*.spec.ts there). Here: the site's
// fields on it, and the busy-machine case that used to restart every gesture at time 0.
const sea=new Int16Array(1024*512).fill(-4000)
const wave:ForceGestureEvent={kind:'tsunami',lon:0,lat:0,radiusDeg:6,strength:1,bearingDeg:90}
const storm:ForceGestureEvent={kind:'storm',lon:-40,lat:20,radiusDeg:8,strength:1,spin:1}
const lift:ForceGestureEvent={kind:'uplift',lon:60,lat:0,radiusDeg:9,strength:.8}
const clocks={fast:()=>()=>0,busy:()=>{let t=0;return()=>(t+=1000)}}
const hash=(d:ReturnType<typeof disturbances>)=>[d.field.heightDelta,d.field.wave,d.field.heat,d.field.windEast,d.field.windNorth].map(a=>Bun.hash(a))

function session(clock:keyof typeof clocks){
  const d=disturbances({checkpoints:0,now:clocks[clock]()})
  d.add(wave)
  for(let i=0;i<4;i++){if(i===2)d.base(sea);if(d.active)d.step(1/30)}
  d.begin();d.add(storm)
  for(let i=0;i<3;i++)if(d.active)d.step(1/30)
  d.begin();d.add(lift)
  for(let i=0;i<2;i++)if(d.active)d.step(1/30)
  // Two undos without snapshots: replays, never a restart, on either machine.
  expect(d.undo()).toBeTrue();expect(d.undo()).toBeTrue()
  for(let i=0;i<3;i++)if(d.active)d.step(1/30)
  while(d.history().replay)d.work()
  return d
}

test('a busy and an idle machine reach the same field after a late bed and deep undos',()=>{
  const fast=session('fast'),busy=session('busy')
  expect(busy.history()).toMatchObject({restarts:0,refused:0,replay:false})
  expect(busy.count).toBe(1)
  expect(busy.field.width).toBe(512)
  expect(hash(busy)).toEqual(hash(fast))
  // The tsunami's own time: 4 steps before the storm stroke, cut back there, then 3 more.
  const ref=disturbances({now:clocks.fast()});ref.base(sea);ref.add(wave)
  for(let i=0;i<7;i++)ref.step(1/30)
  expect(hash(busy)).toEqual(hash(ref))
})
