import {createPlanetForces, type PlanetForces} from '@dajiaohuang/orbcraft/simulation/forces'
import {createEffects,impactDelay,type ForceGestureEvent} from './effects'

/** Editable gestures are small ordered sets of library events. Only transient visuals run on wall time. */
export function disturbances(reducedMotion=false){
  const overlay=createEffects({reducedMotion})
  let field=createPlanetForces({width:384,height:192})
  let current:ForceGestureEvent[]|undefined
  const history:ForceGestureEvent[][]=[]
  let queued:{event:ForceGestureEvent;delay:number}[]=[]
  let eventCount=0
  function replay(){
    // A meteor that is still on its way must not make a crater when the
    // preview finishes loading or when a later gesture is undone.
    const falling=new Set(queued.map(q=>q.event))
    for(const group of history)for(const e of group)if(!falling.has(e))field.apply(e)
  }
  return {
    get field():PlanetForces{return field},
    get active(){return field.active||overlay.active||queued.length>0},
    get count(){return history.length},
    get overlay(){return overlay},
    base(heights:Int16Array){
      // One integral cell average over the existing ETOPO overview per simulation cell.
      if(heights.length!==1024*512)throw new RangeError('Expected the Earth overview')
      const width=512,height=256,elevation=new Float32Array(width*height)
      for(let i=0;i<elevation.length;i++){
        const a=(i%width)*2+Math.floor(i/width)*2048
        elevation[i]=(heights[a]+heights[a+1]+heights[a+1024]+heights[a+1025])*.25
      }
      field=createPlanetForces({width,height,elevation})
      if(history.length)replay()
    },
    begin(){current=undefined},
    add(event:ForceGestureEvent){
      if(eventCount>=720)return false
      if(!current){
        if(history.length>=48)return false
        history.push(current=[])
      }
      if(current.length>=120)return false
      const e={...event}
      current.push(e);eventCount++
      overlay.add(e)
      if(e.kind==='impact')queued.push({event:e,delay:impactDelay})
      else field.apply(e)
      return true
    },
    step(dt:number){
      if(!Number.isFinite(dt)||dt<=0)return
      if(overlay.active)overlay.step(dt)
      if(field.active)field.step(dt)
      if(queued.length){
        queued=queued.filter(q=>{
          if((q.delay-=dt)>0)return true
          field.apply(q.event);return false
        })
      }
    },
    undo(){
      const removed=history.pop()
      if(!removed)return
      eventCount-=removed.length;current=undefined
      queued=queued.filter(q=>!removed.includes(q.event))
      for(const event of removed)overlay.remove(event)
      field.reset();replay()
    },
    clear(){
      history.length=0;eventCount=0;current=undefined;queued=[]
      overlay.clear();field.reset()
    },
  }
}
