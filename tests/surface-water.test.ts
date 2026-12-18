import {expect,test} from 'bun:test'
import {readSolarWaterMask} from '@dajiaohuang/orbcraft/solar/surface'
import {readForceProbe} from '@dajiaohuang/orbcraft/simulation/forces'
import {surfaceWater} from '../src/surfaceWater'
import {waterLevels} from '../src/waterLevels'
import {disturbances} from '../src/disturbances'

const next=()=>new Promise(resolve=>setTimeout(resolve,0))

test('static water waits for the day image, keeps Canvas coverage, and respects the driver limit',async()=>{
  const ac=new AbortController(), calls:number[]=[]
  let paints=0
  const sw=surfaceWater(ac.signal,()=>paints++,async level=>{
    calls.push(level.width)
    return {level,width:level.width,height:level.height,data:new Uint8Array()}
  })
  sw.sample(0,8192,7,false)
  sw.sample(1024,0,7,false)
  expect(calls).toEqual([])
  for(let i=0;i<50;i++)expect(sw.sample(1024,2048,7,true)).toBeUndefined()
  expect(sw.loading).toBeTrue()
  expect(calls).toEqual([2048])
  await next()
  const cpu=sw.sample(1024,2048,7,false)
  expect(cpu?.width).toBe(2048)
  expect(sw.sample(8192,8192,7,true)).toBe(cpu)
  expect(sw.sample(8192,4096,7,false)).toBe(cpu)
  await next()
  expect(sw.sample(8192,8192,7,false)?.width).toBe(4096)
  await next()
  expect(sw.sample(8192,8192,7,false)?.width).toBe(8192)
  expect(sw.sample(1024,2048,7,false)).toBe(cpu)
  expect(calls).toEqual([2048,4096,8192])
  expect(paints).toBe(3)
  ac.abort()
  expect(sw.sample(8192,8192,7,false)).toBeUndefined()
})

test('a bad or offline level cannot evict good data or cause a render loop',async()=>{
  let paints=0,online=false
  const calls:number[]=[],ac=new AbortController()
  const sw=surfaceWater(ac.signal,()=>paints++,async level=>{
    calls.push(level.width)
    if(!online && level.width>512)throw Error('Damaged payload')
    return {level,width:level.width,height:level.height,data:new Uint8Array()}
  })
  for(let i=0;i<3;i++){sw.sample(1024,2048,2,false);await next()}
  const last=sw.sample(1024,2048,2,false)
  expect(last?.width).toBe(512)
  expect(calls).toEqual([2048,512])
  for(let i=0;i<4;i++){
    expect(sw.sample(4096,8192,4,false)).toBe(last)
    await next()
  }
  expect(calls).toEqual([2048,512,4096])
  online=true
  sw.retry()
  sw.sample(4096,8192,4,false)
  ac.abort()
  await next()
  expect(paints).toBe(4)
  expect(sw.sample(4096,8192,4,false)).toBeUndefined()
})

test('the four staged NASA levels pass both pins, open ocean and continental control points',async()=>{
  for(const level of waterLevels){
    const mask=await readSolarWaterMask(level,{baseUrl:'assets/surface',fetch:async url=>new Response(Bun.file(String(url)))})
    const at=(x:number,y:number)=>mask.data[Math.floor((90-y)*mask.height/180)*mask.width+Math.floor((x+180)*mask.width/360)]
    expect(mask.data.length).toBe(level.width*level.height)
    expect(at(-150,0)).toBe(255)
    expect(at(20,22)).toBe(0)
    expect(at(51,39)).toBe(255)
  }
})

test('the display removes the polar artefact without changing the staged water source',async()=>{
  const ac=new AbortController()
  const {promise,resolve}=Promise.withResolvers<void>()
  const local=async(url: unknown)=>new Response(Bun.file(String(url)))
  const sw=surfaceWater(ac.signal,resolve,(level,options)=>readSolarWaterMask(level,{...options,fetch:local}))
  sw.sample(2048,2048,1,false)
  await promise
  const shown=sw.sample(2048,2048,1,false)!
  expect(shown.displayCorrection).toBe('earth-polar-v1')
  expect(shown.data.subarray(-2048).every(value=>value===0)).toBeTrue()
  const source=await readSolarWaterMask(shown.level,{baseUrl:'assets/surface',fetch:local})
  expect(source.displayCorrection).toBeUndefined()
  expect(source.data.subarray(-2048).some(value=>value>0)).toBeTrue()
  expect(shown.data.subarray(1023*1024,1025*1024)).toEqual(source.data.subarray(1023*1024,1025*1024))
  ac.abort()
})

test('real ETOPO does not flood subzero desert cells and initializes the lakes at rest',async()=>{
  const bytes=await Bun.file('assets/elevation/overview.i16').arrayBuffer()
  const d=disturbances()
  d.base(new Int16Array(bytes))
  const at=(lon:number,lat:number)=>readForceProbe(d.field,lon,lat)!
  for(const [x,y] of [[27.1,29.2],[137.5,-28.5],[48,47]]) {
    expect(d.field.groundElevationM![at(x,y).index]).toBeLessThan(0)
    expect(at(x,y).depthM).toBe(0)
  }
  for(const [x,y,l] of [[51,39,-29],[-87,47.6,183.2],[-86.8,44.5,176],[-82.5,44.8,176],[34,43,0],[37.3,23.2,0]]){
    const p=at(x,y)
    expect(p.depthM).toBeGreaterThan(0)
    expect(p.levelChangeM).toBe(0)
    expect(p.depthM+d.field.groundElevationM![p.index]).toBeCloseTo(l,3)
  }
  expect(d.active).toBeFalse()
})
