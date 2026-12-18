import {readSolarWaterMask,type SolarWaterMask} from '@dajiaohuang/orbcraft/solar/surface'
import {waterLevels} from './waterLevels'

/** Static reflectance coverage. This neither changes the DEM nor initializes
 * the solver. Retain a small CPU fallback plus at most one finer image. */
export function surfaceWater(signal:AbortSignal, changed:()=>void, read=readSolarWaterMask) {
  let preview:SolarWaterMask|undefined, fine:SolarWaterMask|undefined
  let pending=0
  const failed=new Set<number>()
  signal.addEventListener('abort',()=>{preview=fine=undefined},{once:true})

  function request(level:typeof waterLevels[number]){
    pending=level.width
    void read(level,{baseUrl:'assets/surface',signal,timeoutMs:30000,polarWaterCorrection:true}).then(mask=>{
      if(signal.aborted)return
      if(mask.width<=2048)preview=mask
      else fine=mask
    }).catch(()=>{
      // A bad or unavailable level must never erase the last good image.
      // Try a smaller one on the next render and retry when back online.
      if(!signal.aborted)failed.add(level.width)
    }).finally(()=>{
      pending=0
      if(!signal.aborted)changed()
    })
  }
  function sample(resolution:number,limit:number,zoom:number,moving:boolean){
    if(signal.aborted || limit<512)return
    const current=fine && fine.width<=limit ? fine : preview && preview.width<=limit ? preview : undefined
    if(resolution>0 && !pending){
      // First light and the Canvas preview never wait for water. While
      // dragging, keep current detail. Fetch the giant grid only up close.
      const base=Math.min(2048,limit)
      const desired=Math.min(limit,zoom>=5 && resolution>=8192 ? 8192 : zoom>=3 && resolution>=4096 ? 4096 : 2048)
      const target=moving || (!preview && !failed.has(base)) ? base : desired
      let choice:typeof waterLevels[number]|undefined
      for(const level of waterLevels) if(level.width<=target && !failed.has(level.width))choice=level
      if(choice && choice.width>(current?.width??0))request(choice)
    }
    return current
  }
  return {
    sample,
    retry(){if(!signal.aborted && failed.size){failed.clear();changed()}},
    get loading(){return pending>0},
  }
}
