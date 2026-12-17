import {expect,test} from 'bun:test'
import {coords,fitZoom,readCoordinates,readSession,viewHash} from '../src/viewState'
import {globeLatitudeLimit} from '@dajiaohuang/orbcraft/view/navigation'

test('coordinates use latitude first, compass notation, full-width punctuation and valid limits',()=>{
  for(const [lon,lat] of [[-178.5,-45.1],[179.75,1],[180,90],[-180,-90],[0,0]]){
    expect(readCoordinates(coords(lon,lat))).toEqual({lon,lat})
    expect(readCoordinates(lat+'，'+lon)).toEqual({lon,lat})
  }
  for(const input of ['','3', 'NaN,33','91,0','0,181','2E 9N','4,5,6','1 80 hidden'])expect(readCoordinates(input)).toBeUndefined()
})
test('a shared link reproduces the view but cannot turn on external data sources',()=>{
  const state=readSession('#lang=zh&lat=70&lon=178.7&map=equal-earth&mode=relief&z=8&sea=64&lighting=0&coasts=1&clouds=0.24&pin=-7.2,179.75&t=1745200000000',1200,750,'en')
  state.layers.remote=true
  const url=viewHash(state)
  expect(url).not.toContain('remote')
  const next=readSession(url+'&remote=1',1200,750,'en')
  expect(next).toEqual({...state,layers:{...state.layers,remote:false}})
})
test('invalid links fall back to local defaults and Mercator stays within its latitude limit',()=>{
  const s=readSession('#map=mercator&lat=90&lon=1999&z=Infinity&lang=xx&mode=bad&coasts=99&pin=80,500&sea=-3000&t=-5&remote=1',390,844,'zh-CN')
  expect(s.lang).toBe('zh')
  expect(s.view).toMatchObject({projection:'mercator',latitude:globeLatitudeLimit('mercator'),longitude:29,mode:'natural',seaLevel:0})
  expect(s.view.zoom).toBe(fitZoom(s.view))
  expect(s.layers.remote||s.layers.coasts).toBeFalse()
  expect(s.point).toBeUndefined()
  expect(s.utc).toBe(Date.UTC(2026,2,20,13))
})
