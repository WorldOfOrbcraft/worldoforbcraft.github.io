import {geoPath, type GeoProjection} from 'd3-geo';
import type {GeoPermissibleObjects} from 'd3-geo';

export type City = {id:string, lon:number, lat:number, name:string, zh:string, country:string, pop:number, capital:boolean};
type Layer = 'borders'|'coasts'|'rivers'|'lakes';
type Layers = Record<Layer|'cities',boolean>;
type Status = 'idle'|'loading'|'ready'|'error';
const urls:Record<Layer,string> = {borders:'countries.geojson',coasts:'coasts.geojson',rivers:'rivers.geojson',lakes:'lakes.geojson'};
const normalize=(s:string)=>s.normalize('NFKC').trim().toLocaleLowerCase();

export function createGeography(onChange:()=>void) {
 let cities:City[] = [], disposed=false;
 const status:Record<Layer|'cities',Status>={cities:'idle',borders:'idle',coasts:'idle',rivers:'idle',lakes:'idle'};
 const data:Partial<Record<Layer,GeoPermissibleObjects>>={}, pending:Partial<Record<Layer|'cities',Promise<void>>>={};
 const controllers=new Set<AbortController>();
 const paths:Partial<Record<Layer,{key:string,path:Path2D}>>={};
 let hits:{city:City,x:number,y:number,w:number,h:number}[]=[];
 function fetchLayer(layer:Layer|'cities'):Promise<void> {
  if(disposed || status[layer]==='ready' || status[layer]==='error') return Promise.resolve();
  if(pending[layer]) return pending[layer]!;
  status[layer]='loading'; const controller=new AbortController();controllers.add(controller);
  const url=layer==='cities'?'cities.json':urls[layer];
  const promise=(async()=>{
   try {
    const response=await fetch('assets/geography/'+url,{signal:controller.signal});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const json=await response.json();
    if(disposed)return;
    if(layer==='cities') {
     if(!Array.isArray(json))throw new Error('Invalid city data');
     cities=(json as City[]).filter(c=>Number.isFinite(c.lon)&&Number.isFinite(c.lat)&&typeof c.name==='string'&&typeof c.zh==='string').sort((a,b)=>b.pop-a.pop);
    } else {
     if(!json || json.type!=='FeatureCollection' || !Array.isArray(json.features))throw new Error('Invalid geography data');
     data[layer]=json as GeoPermissibleObjects;
    }
    status[layer]='ready';onChange();
   } catch {if(!disposed){status[layer]='error';onChange();}}
   finally {controllers.delete(controller);delete pending[layer];}
  })(); pending[layer]=promise;return promise;
 }
 function load(){return fetchLayer('cities');}
 function search(query:string,limit=20):City[] {
  const q=normalize(query);if(!q)return [];
  const count=Number.isFinite(limit)?Math.max(0,Math.min(100,Math.floor(limit))):20;
  return cities.filter(c=>normalize(c.name).includes(q)||normalize(c.zh).includes(q)||normalize(c.country).includes(q)).slice(0,count);
 }
 function draw(ctx:CanvasRenderingContext2D,projection:GeoProjection,layers:Layers,lang:'zh'|'en',selected?:City) {
  if(disposed)return; hits=[];
  for(const layer of Object.keys(urls) as Layer[]) if(layers[layer]) void fetchLayer(layer);
  if(layers.cities)void load();
  const transform=ctx.getTransform();
  const width=ctx.canvas.width/(Math.hypot(transform.a,transform.b)||1),height=ctx.canvas.height/(Math.hypot(transform.c,transform.d)||1);
  const key=JSON.stringify([projection.scale(),projection.translate(),projection.rotate(),projection.center(),projection.angle(),projection.clipAngle(),projection.clipExtent(),projection.precision(),projection.reflectX(),projection.reflectY(),width,height]);
  ctx.save();
  for(const layer of Object.keys(urls) as Layer[]) {
   if(!layers[layer] || !data[layer])continue;
   let cached=paths[layer];
   if(!cached || cached.key!==key) {
    const value=geoPath(projection)(data[layer]!);
    cached={key,path:new Path2D(value||'')};paths[layer]=cached;
   }
   ctx.strokeStyle=layer==='rivers'?'rgba(139,225,238,.45)':layer==='lakes'?'rgba(143,221,236,.45)':'rgba(237,250,255,.42)';
   ctx.lineWidth=layer==='coasts'?0.8:0.55;ctx.stroke(cached.path);
  }
  if(layers.cities && cities.length) {
   ctx.font='12px sans-serif';ctx.textBaseline='middle';ctx.lineJoin='round';
   const candidates=selected?[selected,...cities.filter(c=>c.id!==selected.id)]:cities;
   const occupied:{x:number,y:number,w:number,h:number}[]=[];
   // A clipped point emits nothing. Reuse the clipping stream even at street zoom,
   // where thousands of candidates can be outside the visible window.
   let x=NaN,y=NaN;
   const stream=projection.stream({point(px,py){x=px;y=py;},lineStart(){},lineEnd(){},polygonStart(){},polygonEnd(){},sphere(){}});
   for(const city of candidates) {
    if(hits.length>=35)break;
    x=NaN;
    stream.point(city.lon,city.lat);
    if(!Number.isFinite(x)||x<0||y<0||x>width||y>height)continue;
    const label=lang==='zh'?city.zh||city.name:city.name;
    const w=ctx.measureText(label).width+12,rect={x:x+4,y:y-8,w,h:16};
    if(rect.x+w>width || occupied.some(o=>rect.x<o.x+o.w+4&&rect.x+w+4>o.x&&rect.y<o.y+o.h+3&&rect.y+rect.h+3>o.y))continue;
    occupied.push(rect);hits.push({city,...rect});
    ctx.beginPath();ctx.arc(x,y,city===selected?3:2,0,Math.PI*2);ctx.fillStyle='#e9ffff';ctx.fill();
    ctx.lineWidth=3;ctx.strokeStyle='rgba(3,16,29,.9)';ctx.strokeText(label,x+8,y);
    ctx.fillStyle=city===selected?'#ffffff':'#ccecf1';ctx.fillText(label,x+8,y);
   }
  }
  ctx.restore();
 }
 function hit(x:number,y:number){return hits.find(h=>x>=h.x&&x<=h.x+h.w&&y>=h.y&&y<=h.y+h.h)?.city;}
 function dispose(){disposed=true;controllers.forEach(c=>c.abort());hits=[];cities=[];for(const k of Object.keys(paths) as Layer[])delete paths[k];}
 return {search,load,draw,hit,dispose,get status(){return {...status};}};
}
