import {expect, test} from 'bun:test'
import {createEarthLighting} from '@dajiaohuang/orbcraft/geodesy/earth-lighting'
import {formatCoverage, lunarShadow, obscuration, passageAt, passages, span} from '../src/eclipse'
import {readSession, viewHash} from '../src/viewState'

const clock = createEarthLighting(await Bun.file(new URL('../assets/lighting/earth.bin',import.meta.url)).arrayBuffer())

test('NASA central lines have total and annular coverage with the shipped clock',()=>{
  const [total,ring]=passages
  const eclipse=lunarShadow(clock(total.utc))
  expect(obscuration(eclipse,total.lon,total.lat)).toBe(1)
  expect(obscuration(eclipse,total.lon+180,-total.lat)).toBe(0)
  const partial=obscuration(eclipse,total.lon+5,total.lat)
  expect(partial).toBeGreaterThan(.3)
  expect(partial).toBeLessThan(1)
  const annular=obscuration(lunarShadow(clock(ring.utc)),ring.lon,ring.lat)
  expect(Math.abs(annular-.951**2)).toBeLessThan(.005)
  for(const e of passages){
    const dayAfter=lunarShadow(clock(e.utc+86_400_000))
    expect(obscuration(dayAfter,e.lon,e.lat)).toBe(0)
    for(const limit of [-span,span])expect(passageAt(e.utc+limit)?.id).toBe(e.id)
    expect(passageAt(e.utc+span+1)).toBeUndefined()
  }
})

test('minute scrubbing and camera overrides survive sharing an eclipse view',()=>{
  for(const event of passages){
    const s=readSession('#event='+event.id,390,844,'zh')
    expect([s.utc,s.view.longitude,s.view.latitude]).toEqual([event.utc,event.lon,event.lat])
    s.utc-=23*60_000
    const saved=readSession(viewHash(s),390,844,'zh')
    expect(saved.utc).toBe(s.utc)
    expect(passageAt(saved.utc)?.id).toBe(event.id)
    expect(saved.view.latitude).toBeCloseTo(event.lat,5)
    expect(saved.view.longitude).toBeCloseTo(event.lon,5)
    expect(readSession('#event='+event.id+'&lon=4.2',390,844,'zh').view.longitude).toBe(4.2)
  }
})

test('coverage never rounds a partial eclipse to total or clear',()=>{
  expect([0,.0001,.0005,.959,.9995,.9999,1].map(formatCoverage)).toEqual(
    ['0%','<0.1%','<0.1%','95.9%','>99.9%','>99.9%','100%'])
})
