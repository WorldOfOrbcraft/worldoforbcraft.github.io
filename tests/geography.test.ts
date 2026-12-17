import {afterEach,expect,test} from 'bun:test';
import {geoOrthographic} from 'd3-geo';
import {createGeography} from '../src/geography';

const originalFetch=globalThis.fetch, originalPath=globalThis.Path2D;
afterEach(()=>{globalThis.fetch=originalFetch;globalThis.Path2D=originalPath;});
test('real cities search in Chinese and English, and failed fetch is not retried',async()=>{
 let calls=0;
 globalThis.fetch=(async(input:RequestInfo|URL)=>{calls++;return new Response(await Bun.file(String(input)).arrayBuffer());}) as typeof fetch;
 let updates=0;const geo=createGeography(()=>updates++);
 await Promise.all([geo.load(),geo.load()]);
 expect(calls).toBe(1);expect(geo.search('Singapore')[0]?.zh).toBeTruthy();
 expect(geo.search('北京').some(c=>c.name==='Beijing')).toBe(true);expect(updates).toBe(1);
 geo.dispose();
 let failures=0;globalThis.fetch=(async()=>{failures++;throw Error('offline');}) as typeof fetch;
 const offline=createGeography(()=>{});await offline.load();await offline.load();expect(failures).toBe(1);expect(offline.status.cities).toBe('error');offline.dispose();
});
test('loads enabled vector data once and caches paths across frames',async()=>{
 let calls=0,paths=0;
 globalThis.fetch=(async(input:RequestInfo|URL)=>{calls++;return new Response(await Bun.file(String(input)).arrayBuffer());}) as typeof fetch;
 globalThis.Path2D=class {constructor(){paths++;}} as unknown as typeof Path2D;
 const context={canvas:{width:800,height:600},getTransform:()=>({a:1,b:0,c:0,d:1}),save(){},restore(){},stroke(){},beginPath(){},arc(){},fill(){},measureText:(s:string)=>({width:s.length*7}),strokeText(){},fillText(){}} as unknown as CanvasRenderingContext2D;
 let notify=()=>{};const changed=new Promise<void>(resolve=>{notify=resolve;});
 const geo=createGeography(()=>notify());const projection=geoOrthographic().scale(250).translate([400,300]);
 const layers={cities:false,borders:true,coasts:false,rivers:false,lakes:false};
 geo.draw(context,projection,layers,'en');await changed;
 geo.draw(context,projection,layers,'en');geo.draw(context,projection,layers,'en');
 expect(calls).toBe(1);expect(paths).toBe(1);projection.rotate([5,0,0]);geo.draw(context,projection,layers,'en');expect(paths).toBe(2);geo.dispose();
});
