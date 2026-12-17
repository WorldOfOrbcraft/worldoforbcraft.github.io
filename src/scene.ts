import {mulberry32} from '@dajiaohuang/orbcraft/core/random'
import {centralAngle} from '@dajiaohuang/orbcraft/geodesy'
import {screenPoint, unprojectPoint} from './navigation'
import type {EarthView} from './earth'
import type {Position} from './viewState'

/** Scenery only. The sky is painted once per resize and has no celestial coordinates. */
export function sky(canvas:HTMLCanvasElement,ratio:number){
  const ctx=canvas.getContext('2d')!
  const w=canvas.width/ratio,h=canvas.height/ratio
  ctx.setTransform(ratio,0,0,ratio,0,0)
  const field=ctx.createRadialGradient(w*.44,h*.46,0,w*.44,h*.46,Math.max(w,h)*.69)
  field.addColorStop(0,'#102338');field.addColorStop(.5,'#060f1c');field.addColorStop(1,'#020508')
  ctx.fillStyle=field;ctx.fillRect(0,0,w,h)
  const rng=mulberry32(1371)
  const tones=['#d3e7ff','#b2cfff','#efe9de','#fffaf3']
  for(let i=0,n=Math.min(11500,w*h/535);i<n;i++){
    const x=rng()*w,y=rng()*h,light=rng()**6
    const r=(.24+light*.65)*Math.max(.9,1.15/ratio)
    if(light>.94){
      const g=ctx.createRadialGradient(x,y,0,x,y,4)
      g.addColorStop(0,'#b3d8ff59');g.addColorStop(1,'#81baff00')
      ctx.globalAlpha=.65;ctx.fillStyle=g;ctx.fillRect(x-4,y-4,8,8)
    }
    ctx.globalAlpha=.14+light*.66
    ctx.fillStyle=tones[i%4];ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill()
  }
  ctx.globalAlpha=1
}

export function mark(ctx:CanvasRenderingContext2D,view:EarthView,point:Position){
  const p=screenPoint(view,point.lon,point.lat)
  if(!p.visible)return
  ctx.save()
  ctx.beginPath();ctx.arc(p.x,p.y,4,0,Math.PI*2)
  ctx.fillStyle='#b3f1ff';ctx.fill();ctx.lineWidth=2;ctx.strokeStyle='#001c30';ctx.stroke()
  ctx.beginPath();ctx.arc(p.x,p.y,9,0,Math.PI*2)
  ctx.lineWidth=1.35;ctx.strokeStyle='#e1faff';ctx.shadowColor='#041521';ctx.shadowBlur=4;ctx.stroke()
  ctx.restore()
}

/** Local horizontal scale, measured on the sphere at the centre of the actual projection. */
export function scaleBar(v:EarthView,radiusM:number){
  const x=v.width/2,y=v.height/2
  const a=unprojectPoint(v,x-1,y),b=unprojectPoint(v,x+1,y)
  if(!a||!b)return
  const metres=centralAngle(a,b)*radiusM/2
  if(!(metres>0))return
  const max=metres*(v.width>680?122:77)
  const step=10**Math.floor(Math.log10(max))
  const size=step*(max>=5*step?5:max>=2*step?2:1)
  return {label:size>=1000?size/1000+' km':size+' m',width:size/metres}
}

export function snapshot(layers:HTMLCanvasElement[],file:string){
  const out=document.createElement('canvas')
  out.width=layers[0].width;out.height=layers[0].height
  const c=out.getContext('2d')!
  for(const layer of layers)c.drawImage(layer,0,0,out.width,out.height)
  return new Promise<void>((resolve,reject)=>out.toBlob(blob=>{
    if(!blob){reject(new Error('PNG'));return}
    const a=document.createElement('a')
    a.href=URL.createObjectURL(blob);a.download=file;a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);resolve()
  },'image/png'))
}
