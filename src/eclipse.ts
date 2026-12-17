import {bodyPreset} from '@dajiaohuang/orbcraft/geodesy/bodies'
import {createEclipseField,eclipseVisibility,type EclipseField} from '@dajiaohuang/orbcraft/gpu'
import type {EarthLighting} from '@dajiaohuang/orbcraft/geodesy/earth-lighting'

// Central-line locations from NASA GSFC, SE2024Apr08Tpath / SE2023Oct14Apath.
// A preset centres the camera. Every pixel and every other time come from the clock.
export const passages=[
  {id:'total-2024',utc:Date.UTC(2024,3,8,18,54),lon:-92-17.6/60,lat:35+39.2/60,zh:'2024 日全食',en:'2024 total'},
  {id:'annular-2023',utc:Date.UTC(2023,9,14,17,30),lon:-89-3.4/60,lat:18+41.8/60,zh:'2023 日环食',en:'2023 annular'},
] as const
export const span=90*60_000
export const passageAt=(utc:number)=>passages.find(e=>Math.abs(utc-e.utc)<=span)
const radians=Math.PI/180,earth=bodyPreset(399)!.radii
const R=earth[0]/1000
const solar=bodyPreset(10)!.radii[0]/1000,lunar=bodyPreset(301)!.radii[0]/1000
export const polarSquared=(earth[2]/earth[0])**2
function position([lon,lat]:readonly number[],range:number,radius:number){
  const h=range*Math.cos(lat*radians)
  return {x:h*Math.cos(lon*radians),y:h*Math.sin(lon*radians),z:range*Math.sin(lat*radians),radius}
}
export function lunarShadow(light:EarthLighting){
  return createEclipseField(R,position(light.sun,light.sunDistanceKm,solar),[position(light.moon,light.moonDistanceKm,lunar)])
}

// Take a geodetic unit normal to its point on the ellipsoid, in equatorial radii.
export function transmission(field:EclipseField,x:number,y:number,z:number){
  const n=1/Math.sqrt(1-(1-polarSquared)*z*z)
  return eclipseVisibility(field,n*x,n*y,n*polarSquared*z)
}
export function obscuration(field:EclipseField|undefined,lon:number,lat:number){
  if(!field)return 0
  const {x,y,z}=position([lon,lat],1,0)
  if(x*field.sun[0]+y*field.sun[1]+z*field.sun[2]<=0)return 0
  return 1-transmission(field,x,y,z)
}
export function formatCoverage(value:number){
  if(value===1)return '100%'
  if(value===0)return '0%'
  if(value<=.0005)return '<0.1%'
  if(value>=.9995)return '>99.9%'
  return (value*100).toFixed(1)+'%'
}
