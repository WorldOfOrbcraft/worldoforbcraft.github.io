import {expect,test} from 'bun:test'
import {earthDisplay} from '../src/earthDisplay'
import type {Earth, EarthProjection} from '../src/earth'

function harness(noGL=false) {
  const calls:string[]=[]
  let visible:HTMLCanvasElement
  function canvas():HTMLCanvasElement {
    const el={width:1200,height:700,cloneNode:canvas,replaceWith(next:HTMLCanvasElement){
      expect(el).toBe(visible)
      visible=next
    }} as unknown as HTMLCanvasElement
    return el
  }
  let ready=false
  function renderer(name:string):Earth {
    return {
      stats:()=>({loaded:0,resolution:0,pending:0}),
      render(){},dispose(){calls.push(name+' disposed')},
    }
  }
  const gpu:Earth={...renderer('gpu'),
    finishPrograms(id?:EarthProjection){ready=true;calls.push('capture '+id)},
    programStatus(id?:EarthProjection){return id==='equal-earth'?'failed':ready?'ready':'compiling'}}
  const world=visible=canvas()
  const display=earthDisplay(world,noGL?undefined:gpu,()=>{calls.push('open');return renderer('cpu')})
  return {world,display,calls,gpu,current:()=>visible,finish(){ready=true}}
}
test('preview, switching and resizing keep a single active canvas and retire temporary resources',()=>{
  const {world,display,calls,gpu,current,finish}=harness()
  const preview=display.select('orthographic')
  expect(preview).toBeDefined()
  expect(display.webgl).toBe(false)
  expect(current()).not.toBe(world)
  expect(current().width).toBe(1200)
  current().width=520
  expect(display.select('mercator')).toBe(preview)
  finish()
  expect(display.select('mercator')).toBe(gpu)
  expect(current()).toBe(world)
  expect(current().width).toBe(520)
  expect(display.webgl).toBe(true)
  expect(display.select('equal-earth')).not.toBe(gpu)
  expect(display.select('mercator')).toBe(gpu)
  display.dispose();display.dispose()
  expect(calls).toEqual(['open','cpu disposed','open','cpu disposed','gpu disposed'])
})
test('captures wait for only the selected map, or use Canvas while the context is lost',()=>{
  const {world,display,calls,gpu,current}=harness()
  expect(display.select('mercator',false,true)).toBe(gpu)
  expect(calls).toEqual(['capture mercator'])
  expect(display.select('orthographic',true,true)).not.toBe(gpu)
  expect(current()).not.toBe(world)
  expect(display.select('orthographic')).toBe(gpu)
  expect(calls).toEqual(['capture mercator','open','cpu disposed'])
  display.dispose()
})
test('no WebGL uses one permanent Canvas binding across all projections',()=>{
  const {display,calls,current}=harness(true)
  const initial=display.select('orthographic')
  expect(initial).toBeDefined()
  expect(display.select('equal-earth',false,true)).toBe(initial)
  expect(display.canvas).toBe(current())
  expect(display.webgl).toBe(false)
  display.dispose()
  expect(calls).toEqual(['open','cpu disposed'])
})
