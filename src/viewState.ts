import {passages} from './eclipse'
import {globeLatitudeLimit} from '@dajiaohuang/orbcraft/view/navigation'
import {lightingRange} from '@dajiaohuang/orbcraft/geodesy/earth-lighting'
import type {EarthProjection, EarthView} from './earth'
import {flags, maps, modes, type Lang, type Flag} from './chrome'

export type Layers=Record<Flag,boolean>
export interface Position{lon:number;lat:number}
export interface Session{
  lang:Lang
  view:EarthView
  layers:Layers
  utc:number
  point?:Position
}
export const clamp=(x:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,x))
export function fitZoom(view:Pick<EarthView,'width'|'height'|'projection'>){
  const {width:w,height:h,projection:p}=view
  const world=p==='orthographic' ? Math.min(w*(w<720?.85:.78),h*(h<720?.715:.726))*Math.PI/2
    :p==='equal-earth'?Math.min(w*.935,h*1.58):Math.min(w*.93,h*1.35)
  return clamp(Math.log2(world/256),0,14)
}
export function constrainLatitude(projection:EarthProjection,lat:number){
  const limit=globeLatitudeLimit(projection)
  return clamp(lat,-limit,limit)
}
export function coords(lon:number,lat:number,digits=2){
  const angle=(a:number)=>Math.abs(a).toFixed(digits)+'°'
  return angle(lat)+(lat<0?'S':'N')+'  '+angle(lon)+(lon<0?'W':'E')
}
export function readCoordinates(input:string): Position|undefined {
  // In the search field the human-readable order is latitude, longitude.
  const match=/^\s*([+-]?(?:\d+\.?\d*|\.\d+))°?\s*([NS])?\s*[,，\s]\s*([+-]?(?:\d+\.?\d*|\.\d+))°?\s*([EW])?\s*$/i.exec(input)
  if(!match)return
  let lat=Number(match[1]),lon=Number(match[3])
  if(Math.abs(lat)>90||Math.abs(lon)>180)return
  if(match[2])lat=Math.abs(lat)*(match[2].toUpperCase()==='S'?-1:1)
  if(match[4])lon=Math.abs(lon)*(match[4].toUpperCase()==='W'?-1:1)
  return {lon,lat}
}
export function readSession(hash:string,width:number,height:number,language:string):Session{
  const p=new URLSearchParams(hash.replace(/^#/,''))
  const num=(key:string,fallback:number,min:number,max:number)=>{
    if(!p.get(key)?.trim())return fallback
    const value=Number(p.get(key))
    return Number.isFinite(value)&&value>=min&&value<=max?value:fallback
  }
  const option=<T extends string>(name:string,set:readonly T[],fallback:T)=>set.find(item=>item===p.get(name))??fallback
  const lang=option('lang',['zh','en'] as const,language.toLowerCase().startsWith('zh')?'zh':'en')
  const passage=passages.find(e=>e.id===p.get('event'))
  const projection=option('map',maps,'orthographic')
  const layers:Layers={coasts:false,lakes:false,rivers:false,borders:false,cities:false,grid:false,lighting:true,atmosphere:true,remote:false}
  for(const id of flags)if(id!=='remote')layers[id]=Boolean(num(id,Number(layers[id]),0,1))
  const view:EarthView={
    width,height,projection,mode:option('mode',modes,'natural'),latitude:constrainLatitude(projection,num('lat',passage?.lat??23,-90,90)),
    longitude:num('lon',passage?.lon??29,-180,180),zoom:num('z',fitZoom({width,height,projection})+(passage ? .45 : 0),0,14),atmosphere:layers.atmosphere,
    time:0,clouds:num('clouds',.52,0,1),seaLevel:num('sea',0,-1000,200),grid:layers.grid,lighting:layers.lighting,
    sun:[-13,0],
  }
  const utc=num('t',passage?.utc??Date.UTC(2026,2,20,13),...lightingRange)
  const point=readCoordinates(p.get('pin')??'')
  return {lang,view,layers,utc,point}
}
export function viewHash({view:v,lang,utc,point,layers}:Session){
  const p=new URLSearchParams({lang,lon:v.longitude.toFixed(6),lat:v.latitude.toFixed(6),z:v.zoom.toFixed(4),map:v.projection,
    mode:v.mode,clouds:v.clouds.toFixed(2),sea:String(v.seaLevel),t:String(Math.floor(utc))})
  for(const id of flags)if(id!=='remote'&&(layers[id]!==['lighting','atmosphere'].includes(id)))p.set(id,layers[id]?'1':'0')
  if(point)p.set('pin',point.lat.toFixed(6)+','+point.lon.toFixed(6))
  return '#'+p.toString()
}
