// GLSL of the Earth canvas: one full-screen triangle whose fragments run an Orbcraft GPU inverse (orthographic, Equal
// Earth or Mercator) from the pixel to the body-fixed direction, then shade imagery, relief, the interactive forces
// and the atmosphere. Colour work happens in linear light and is encoded to sRGB once, premultiplied for a transparent
// canvas. Scientific inputs (Blue Marble, Black Marble, ETOPO) and the illustrative force fields are kept apart: the
// force layers only change the surface through numbers (height, sea-surface slope, heat, ground motion, air
// transport) and nothing is painted as a pattern; the thermal mode is a display palette, not a measurement.
// No term depends on wall time, so a still field gives a still picture. Where the caller passes a modern water mask
// (uWater, coverage.ts), it alone decides the static sea, lakes and land; otherwise the imagery's colour and ETOPO do.
import {polarSquared} from './eclipse'
import {eclipseGLSL,eclipseUniformNames,inverseShader,surfaceResponseGLSL,HOT_ROCK_KELVIN} from '@dajiaohuang/orbcraft/gpu'
import type {GlslInverse} from '@dajiaohuang/orbcraft/gpu'
import {cubicGridGLSL,FORCE_SURFACE,WATER_SLOPE_SCALE,waterPlaneGLSL} from './waterPlane'
import {surfaceTileShader} from './surfaceTiles'
import {earthDetailShader} from './earthDetailShader'

/** Sea-foam albedo, linear (Orbcraft's display-encoded FORCE_SURFACE.foam, about 0.55 linear; Whitlock et al. 1982). */
const f3 = (c: readonly number[]) => `vec3(${c.map(x => Number.isInteger(x) ? x + '.' : String(x)).join(',')})`
/** Display metres of ground displacement per unit of the normalised shake intensity (before the 110 × force exaggeration). */
export const SHAKE_M = 800

/** Uniform names read by `createEarth`; the probe variant uses the projection ones only. */
export const earthUniformNames = [
  ...eclipseUniformNames,
  'uScreen', 'uOrigin', 'uRotation', 'uDevice', 'uFlat', 'uSun', 'uLighting', 'uMode', 'uClouds',
  'uAtmosphere', 'uSeaLevel', 'uGrid', 'uScale', 'uHas', 'uDetail', 'uImagery', 'uHasWater',
  'uDay', 'uNight', 'uCloud', 'uElevation', 'uGround', 'uWave', 'uWind', 'uHeat', 'uWater', 'uTileAtlas', 'uTileIndex',
] as const

export const earthVertex = `#version 300 es
void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.-1.,0.,1.);}
`

/**
 * The fragment shader for one projection. `detail` (default true) adds the hydro, fine DEM, fine imagery and basin
 * layers of earthDetail.ts; the plain variant is the fallback where that one does not link. `probe` writes the body-fixed longitude and latitude in degrees and a hit
 * flag to a float target instead of a colour, so that a test can read back exactly where each pixel lands.
 */
export function earthFragment(inverse: GlslInverse, options: {probe?: boolean, detail?: boolean} = {}): string {
  const ortho = inverse.id === 'orthographic'
  return `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
${ortho ? '#define ORTHO 1' : ''}
${options.probe ? '#define PROBE 1' : ''}
${options.detail !== false && !options.probe ? '#define DETAIL 1' : ''}
${eclipseGLSL}
${surfaceResponseGLSL}
${cubicGridGLSL}
${waterPlaneGLSL}
const float PI=3.141592653589793;
const float TAU=6.283185307179586;
const float EARTH_M=6371008.8;
uniform vec3 uScreen;uniform vec2 uOrigin;uniform mat3 uRotation;
uniform vec3 uDevice; // device height, CSS pixels per device pixel, dither seed
uniform float uFlat;
uniform vec3 uSun;uniform float uLighting;uniform int uMode;uniform float uClouds;
uniform float uAtmosphere;uniform float uSeaLevel;uniform vec4 uGrid;uniform vec4 uScale; // pixels/rad, K per unit heat, cloud fade, halo extent
uniform vec4 uHas; // overview elevation, forces, night lights, cloud imagery
uniform float uDetail;
uniform float uImagery; // 1 once a day image is resident
uniform float uHasWater; // 1 while a water mask is resident
uniform sampler2D uDay;uniform sampler2D uNight;uniform sampler2D uCloud;uniform sampler2D uElevation;
uniform sampler2D uGround; // interactive height change (m) and normalised shake, one RG16F texture
uniform sampler2D uWave; // sea surface: level (m), breaking foam, east and north free-surface slope (× WATER_SLOPE_SCALE)
uniform sampler2D uWind; // speed (m/s), signed wetting, back-traced air displacement (radians east and north)
uniform sampler2D uHeat;
uniform sampler2D uWater; // modern water coverage: 1 water (sea, lakes, rivers), 0 land, linear fraction between
${surfaceTileShader}
${inverseShader(inverse, {name: 'earthInverse'})}
out vec4 outColor;
#ifdef DETAIL
${earthDetailShader}
#endif

vec3 lin(vec3 c){return c*c*(c*.305306+.682171)+c*.012522;} // sRGB to linear, close fit
vec3 srgb(vec3 c){c=max(c,0.);vec3 s1=sqrt(c),s2=sqrt(s1),s3=sqrt(s2);return .585122381*s1+.783140355*s2-.368262736*s3;}
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*vnoise(p);p=p*2.03+17.1;a*=.5;}return s;}
vec3 dirOf(vec2 uv){float lon=(uv.x-.5)*TAU,lat=(.5-uv.y)*PI;return vec3(cos(lat)*cos(lon),cos(lat)*sin(lon),sin(lat));}
vec2 uvOf(vec3 d){return vec2(atan(d.y,d.x)/TAU+.5,.5-asin(clamp(d.z,-1.,1.))/PI);}
vec3 soft(vec3 c){vec3 k=vec3(.82);return mix(c,k+(1.-k)*(1.-exp(-(c-k)/(1.-k))),step(k,c));}

// Hypsometric tint for the relief mode: ETOPO elevation above the chosen sea level, metres.
vec3 hypsometric(float h){
  if(h<0.){float d=-h;
    vec3 c=mix(vec3(.50,.76,.86),vec3(.27,.55,.78),smoothstep(0.,200.,d));
    c=mix(c,vec3(.10,.27,.55),smoothstep(200.,3500.,d));
    return lin(mix(c,vec3(.04,.10,.30),smoothstep(3500.,8000.,d)));}
  vec3 c=mix(vec3(.30,.50,.30),vec3(.58,.64,.40),smoothstep(0.,400.,h));
  c=mix(c,vec3(.80,.70,.50),smoothstep(400.,1400.,h));
  c=mix(c,vec3(.62,.47,.37),smoothstep(1400.,3000.,h));
  return lin(mix(c,vec3(.95,.94,.93),smoothstep(3200.,5200.,h)));
}
// Display palette for the thermal mode (illustrative degrees Celsius).
vec3 thermal(float t){float x=clamp((t+40.)/90.,0.,1.);
  vec3 c=mix(vec3(.10,.08,.30),vec3(.16,.30,.68),smoothstep(0.,.25,x));
  c=mix(c,vec3(.42,.70,.86),smoothstep(.22,.45,x));
  c=mix(c,vec3(.93,.90,.78),smoothstep(.45,.6,x));
  c=mix(c,vec3(.96,.62,.30),smoothstep(.6,.75,x));
  c=mix(c,vec3(.80,.20,.14),smoothstep(.75,.92,x));
  return lin(mix(c,vec3(1.,.95,.75),smoothstep(.95,1.,x)));}

void main(){
  vec2 pixel=vec2(gl_FragCoord.x,uDevice.x-gl_FragCoord.y)*uDevice.y;
  vec2 rel=pixel-uScreen.xy;
  vec2 plane=vec2(rel.x,-rel.y)*uScreen.z+uOrigin;
  vec3 d=vec3(1,0,0);
  float cover=1.;
#ifdef ORTHO
  float rr=length(plane);
  // Pixels past the limb borrow the limb point: the halo and the anti-aliased edge read the same direction.
  vec2 inside=uScreen.xy+rel*min(1.,.99999/max(rr,1e-9));
  earthInverseDirection(inside,uScreen,uOrigin,uRotation,d);
  cover=clamp((1.-rr)/max(fwidth(rr),1e-7)+.5,0.,1.);
#else
  bool hit=earthInverseDirection(pixel,uScreen,uOrigin,uRotation,d);
  // Four sub-samples of the outline (the map's own inverse) anti-alias Equal Earth's curve and Mercator's band.
  float q=.25*uDevice.y;int n=0;vec3 e;
  if(earthInverseDirection(pixel+vec2(-q,-q),uScreen,uOrigin,uRotation,e)){n++;if(!hit)d=e;}
  if(earthInverseDirection(pixel+vec2(q,-q),uScreen,uOrigin,uRotation,e)){n++;if(!hit)d=e;}
  if(earthInverseDirection(pixel+vec2(-q,q),uScreen,uOrigin,uRotation,e)){n++;if(!hit)d=e;}
  if(earthInverseDirection(pixel+vec2(q,q),uScreen,uOrigin,uRotation,e)){n++;if(!hit)d=e;}
  cover=float(n)*.25;
#endif
  d=normalize(d);
  float lonR=atan(d.y,d.x),latR=atan(d.z,length(d.xy));
  vec2 uv=vec2(lonR/TAU+.5,.5-latR/PI);
  // Texture gradients wrapped across the antimeridian, so the seam keeps its mip level.
  vec2 gx=dFdx(uv),gy=dFdy(uv);gx.x-=round(gx.x);gy.x-=round(gy.x);
  vec2 ll=degrees(vec2(lonR,latR));
  vec2 fwLat=vec2(fwidth(ll.y));
  float fwLon=min(fwidth(ll.x),fwidth(mod(ll.x+360.,360.)));
#ifdef DETAIL
  // Fine day and night windows (premultiplied); gradients taken before any fragment returns.
  vec2 rll=refOffset(d); // small-angle position relative to the view centre, for every detail window
  vec3 dayW=imageUV(3,rll,uImageInfo.z),nightW=imageUV(4,rll,uImageInfo.w);
  vec2 dgx=dFdx(dayW.xy),dgy=dFdy(dayW.xy),ngx=dFdx(nightW.xy),ngy=dFdy(nightW.xy);
#endif
#ifdef PROBE
  outColor=vec4(ll,cover,1.);
  return;
#endif
  if(cover<=0.
#ifdef ORTHO
    &&rr>1.+uScale.w
#endif
  ){outColor=vec4(0);return;}

  vec3 up=d;
  float cl=max(cos(latR),.02);
  vec3 east=vec3(-sin(lonR),cos(lonR),0.);
  vec3 north=cross(up,east);
  vec3 V=uFlat>.5?up:vec3(uRotation[0][0],uRotation[0][1],uRotation[0][2]);
  bool lighting=uLighting>.5&&uMode!=1;
  vec3 L=lighting?uSun:normalize(mix(V,vec3(0,0,1),.25)+.35*cross(vec3(0,0,1),V));
  float mu=dot(up,L);
  float sunUp=lighting?mu:1.;
  float dayF=smoothstep(-.1,.18,sunUp);
  float twilight=lighting?exp(-pow((mu+.01)/.06,2.)):0.;
  vec3 sunCol=mix(vec3(1.,.62,.40),vec3(1.,.98,.95),smoothstep(-.02,.30,sunUp));

  // Modern water coverage, averaged over the pixel's footprint by the mip chain.
  bool masked=uHasWater>.5;
  float maskWater=masked?textureGrad(uWater,uv,gx,gy).r:0.;
  // Imagery: best global level, then 16k detail tiles where they are resident.
  vec3 dayS=textureGrad(uDay,uv,gx,gy).rgb;
  if(uImagery<.5&&uHas.x>.5){
    // No imagery yet (or none at all): a plain physical palette from ETOPO stands in for it.
    float h=texture(uElevation,uv).r,alat=abs(degrees(latR));
    vec3 landS=mix(vec3(.24,.33,.16),vec3(.62,.53,.38),smoothstep(12.,22.,alat)*(1.-smoothstep(34.,44.,alat)));
    landS=mix(landS,vec3(.30,.36,.22),smoothstep(40.,50.,alat));
    landS=mix(landS,vec3(.52,.46,.40),smoothstep(1500.,3500.,h));
    landS=mix(landS,vec3(.90,.92,.94),max(smoothstep(62.,72.,alat),smoothstep(4500.,5500.,h)));
    vec3 seaS=mix(vec3(.10,.32,.42),vec3(.03,.09,.24),smoothstep(0.,2500.,-h));
    dayS=mix(seaS,landS,masked?1.-maskWater:smoothstep(-1.,1.,h));
  }
  if(uDetail>.5)dayS=sampleDetail(uv,dayS);
#ifdef DETAIL
  if(dayW.z>0.){vec4 f=textureGrad(uFineImage,vec3(dayW.xy,0.),dgx,dgy);
    if(f.a>.004)dayS=mix(dayS,f.rgb/f.a,dayW.z*smoothstep(.2,.9,f.a));}
#endif
  vec3 albedo=lin(dayS);
  float dayLum=dot(albedo,vec3(.2126,.7152,.0722));
  // Water from colour (fine) refined by ETOPO (coarse): Blue Marble seas are blue-dominant and dark.
  float colourWater=smoothstep(.015,.06,dayS.b-max(dayS.r*1.05,dayS.g*.92))*smoothstep(.55,.25,dayS.g);

  float hasElev=uHas.x,hasForce=min(uHas.y,1.);
  vec4 motion=hasForce>.5?texture(uWind,uv):vec4(0);
  vec2 tex=vec2(1./1024.,1./512.);
  float e0=hasElev>.5?texture(uElevation,uv).r:mix(400.,-3800.,masked?maskWater:colourWater);
  // Hydro (spill levels), the fine DEM and basin zones, where the caller supplied them.
  float hasSpill=0.,seaNow=0.,seaThen=0.;int zone=0;
#ifdef DETAIL
  Ground ground=detailGround(rll);
  if(ground.level>0){e0=ground.h;hasElev=1.;}
  hasSpill=ground.hasSpill;
  seaNow=smoothstep(.4,.6,seaShare(ground.spill,ground.f,uSeaLevel));seaThen=smoothstep(.4,.6,seaShare(ground.spill,ground.f,0.));
  zone=basinZone(rll);
#endif
  float dh=hasForce>.5?texture(uGround,uv).r:0.;
  // The water mask decides the static surface (turbid estuaries, shallow seas, snow and low inland ground keep their
  // true state). Without it: far from the coast the DEM decides; near it the imagery draws the finer shoreline.
  float land0=masked?1.-maskWater:mix(1.-colourWater,step(0.,e0),hasElev*smoothstep(120.,450.,abs(e0)));
  float total=e0+dh;
  float aaH=max(fwidth(total),.5),aaH0=max(fwidth(e0),.5);
  float wetNow,wetThen;
  if(hasSpill>.5){
    // Ocean where the finest hydro grid joins the open sea at that level (spill <= level) and the ground is below it.
    wetNow=seaNow*clamp((uSeaLevel-total)/aaH+.5,0.,1.);
    wetThen=seaThen*clamp(-e0/aaH0+.5,0.,1.);
  }else{
    wetNow=smoothstep(uSeaLevel+2.,uSeaLevel-25.,total);wetThen=smoothstep(2.,-25.,e0);
  }
  // Only a change of state paints: land newly under the sea, or seabed newly above it.
  float flood=land0*max(wetNow-wetThen,0.);
  float floodDepth=max(0.,uSeaLevel-total);
  float exposed=(1.-land0)*max(wetThen-wetNow,0.);
  // At the datum the integrated water column controls wetting and drying.
  // An independent level or basin experiment keeps its own hydraulic mask.
  if(uHas.y>1.5 && uSeaLevel==0. && zone==0){
    // Water in the solver cell can cover a low beach while missing the higher bank.
    // Sample at LOD zero inside this non-uniform branch, as in Canvas.
    if(motion.y>0.)floodDepth=max(0.,textureLod(uWave,uv,0.).r-total);
    flood=land0*max(motion.y,0.)*ocFloodCover(floodDepth);
    exposed=(1.-land0)*max(-motion.y,0.);
  }
  float waterLevel=uSeaLevel,basinDepth=0.,natWet=0.;
  if(zone>0){
    // A basin zone floods by height against its own level; its natural water (imagery) drains below it.
    waterLevel=zone==1?uBasinLevels.x:uBasinLevels.y;
    float wz=clamp((waterLevel-total)/aaH+.5,0.,1.);
    flood=land0*wz;exposed=(1.-land0)*(1.-wz);natWet=(1.-land0)*wz;
    basinDepth=waterLevel-total;
  }
  float water=clamp(1.-land0+flood-exposed,0.,1.);

  // Relief normal: the finest DEM over a step of at least one cell and one pixel, exaggerated less the finer it is,
  // plus the interactive height change; both from central differences.
  float cellM=tex.y*PI*EARTH_M,pixM=max(fwLat.x,1e-7)*(PI/180.)*EARTH_M;
  vec2 slope=vec2(0);bool demSlope=false;
#ifdef DETAIL
  if(ground.level>0)demSlope=detailSlope(ground,rll,pixM,cl,slope,cellM);
#endif
  float hx0=0.,hx1=0.,hy0=0.,hy1=0.;
  if(!demSlope&&uHas.x>.5){
    hx0=texture(uElevation,uv-vec2(tex.x,0)).r;hx1=texture(uElevation,uv+vec2(tex.x,0)).r;
    hy0=texture(uElevation,uv+vec2(0,tex.y)).r;hy1=texture(uElevation,uv-vec2(0,tex.y)).r;
    slope=vec2((hx1-hx0)/(2.*tex.x*TAU*EARTH_M*cl),(hy1-hy0)/(2.*tex.y*PI*EARTH_M));
    cellM=tex.y*PI*EARTH_M;
  }
  float exag=clamp(1.+.7*log2(max(cellM,1.)/100.),1.,7.);
  slope*=uMode==2?2.*exag:exag*(1.-water);
  if(hasForce>.5){
    // The height change, and the travelling seismic rings read as ground displacement (shake is a normalised
    // intensity; SHAKE_M display metres per unit), both with the same exaggeration; they tilt the normal and nothing else.
    const float k=110.,SHAKE_M=${SHAKE_M}.;
    vec2 ex=vec2(tex.x,0),ny=vec2(0,tex.y);
    // Both fields at the same four taps of the one ground texture.
    const vec2 G=vec2(k,k*SHAKE_M);
    hx0=dot(texture(uGround,uv-ex).rg,G);hx1=dot(texture(uGround,uv+ex).rg,G);
    hy0=dot(texture(uGround,uv+ny).rg,G);hy1=dot(texture(uGround,uv-ny).rg,G);
    slope+=vec2((hx1-hx0)/(2.*tex.x*TAU*EARTH_M*cl),(hy1-hy0)/(2.*tex.y*PI*EARTH_M));
  }
  vec3 Nr=normalize(up-slope.x*east-slope.y*north);

  // Wet neighbours determine the slope, so the coast itself never tilts the water normal.
  // Only foam from a compressive front changes albedo. Four bilinear taps reconstruct
  // a bounded cubic B-spline without overshoot.
  float foam=0.;vec2 wslope=vec2(0),wtilt=vec2(0);vec2 back=vec2(0);
  float heat=0.,heatK=0.;
  if(hasForce>.5){
    vec2 ft=1./vec2(textureSize(uWave,0));
    vec4 sea=ocCubicGrid(uWave,uv,ft);
    foam=clamp(sea.g,0.,1.);
    wslope=sea.ba*${1 / WATER_SLOPE_SCALE};
    wtilt=ocWaterTilt(wslope);
    back=motion.ba;
    heatK=ocCubicGrid(uHeat,uv,ft).r*uScale.y;
    heat=heatK/${HOT_ROCK_KELVIN.scale}.;
  }
  // Long-wave slopes are 1e-6 … 1e-3; the shading tilt is monotonic in log slope, continuous and bounded
  // (docs/physical-forces.md). The mirror reflection uses the actual slope: a 1e-4 slope moves the glint by 1e-4 rad.
  vec3 Nw=normalize(up-(wtilt.x*east+wtilt.y*north));
  vec3 Ns=normalize(up-(wslope.x*east+wslope.y*north));
  vec3 Lw=normalize(L+.45*normalize(north-east));
  float waveShade=clamp((dot(Nw,Lw)+.25)/(dot(up,Lw)+.25),.45,1.8);

  // Surface colour changes caused by the forces and the sea level.
  // Retain measured texture in displaced or scorched material. Apply the
  // same display-space albedo response as Orbcraft's planet discs.
  if(hasForce>.5)albedo=lin(dayS*ocRockAlbedoFactor(dh,heat,water));
  float rise=smoothstep(150.,2600.,dh)*(1.-water);
  albedo=mix(albedo,lin(vec3(.40,.34,.29)),rise*.6);
  albedo=mix(albedo,vec3(.80),smoothstep(3800.,5400.,total)*smoothstep(80.,900.,dh)*(1.-water));
  albedo=mix(albedo,lin(vec3(.55,.49,.40)),zone==0?exposed:0.);
  // Silty shallows over the drowned ground, clearing to open-sea blue with depth.
  vec3 floodCol=mix(lin(vec3(.16,.30,.30)),lin(vec3(.04,.12,.26)),smoothstep(0.,150.,floodDepth));
  if(zone==0)albedo=mix(albedo,floodCol,flood*(.6+.4*smoothstep(0.,40.,floodDepth)));
  else{
    // Basin palette (display only): shallow and deep water by depth below the basin level, newly bare bed as a white
    // salt crust within a few metres of the waterline, older exposed bed as pale sediment.
    float depth=max(basinDepth,0.),above=max(-basinDepth,0.);
    vec3 tint=mix(lin(vec3(.25,.62,.58)),lin(vec3(.03,.10,.27)),smoothstep(1.,40.,depth));
    albedo=mix(albedo,tint,natWet*.55+flood);
    vec3 bed=mix(lin(vec3(.60,.52,.40)),lin(vec3(.47,.42,.35)),smoothstep(15.,80.,above));
    bed*=.92+.16*fbm(ll*vec2(40.,40.));
    bed=mix(lin(vec3(.93,.92,.86)),bed,smoothstep(3.,15.,above));
    albedo=mix(albedo,bed,exposed);
  }
  foam*=water*hasForce;
  albedo=mix(albedo,lin(${f3(FORCE_SURFACE.foam)}),foam);

  vec3 col;
  // Relief relative to flat ground keeps the Blue Marble's own shading and adds what the DEM or forces bring.
  // An oblique bias towards the north-west keeps relief legible under a high sun.
  vec3 Lrel=normalize(L+.55*normalize(north-east));
  float relief=clamp((dot(Nr,Lrel)+.2)/(dot(up,Lrel)+.2),.3,2.2);
  float shading=mix(relief,waveShade,water*hasForce);
  float lit=lighting?max(mu,0.)*mix(1.,shading,smoothstep(-.05,.15,mu)):shading*.92+.08;

  if(uMode==2){
    // Relief: ETOPO hypsometry with hillshade; Blue Marble luminance adds detail finer than the 1024 overview.
    vec3 base=hasElev>.5||hasForce>.5?hypsometric(total-uSeaLevel):albedo;
    // With spill levels or a basin: water and land from the connectivity, not from the sign of the height alone.
    if(hasSpill>.5||zone>0)base=mix(hypsometric(max(total-waterLevel,0.)),hypsometric(min(total-waterLevel,-1.)),water);
    float lod=log2(max(max(length(gx),length(gy))*float(textureSize(uDay,0).x),1.));
    float fine=dayLum/max(dot(lin(textureLod(uDay,uv,lod+2.5).rgb),vec3(.2126,.7152,.0722)),.004);
    base*=mix(1.,clamp(fine,.6,1.5),.5);
    float shade=clamp(dot(Nr,normalize(-.45*east+.45*north+.77*up))*1.25,0.,1.3);
    col=base*(.3+.75*shade)*(lighting?mix(.22,1.,dayF):1.);
  }else if(uMode==3){
    // Thermal: an illustrative temperature from latitude, altitude, sunlight and the forces' heat anomaly.
    float t=-26.+54.*pow(cl,1.4)-6.5*max(total-uSeaLevel,0.)/1000.+(lighting?7.*mu:0.)*(1.-.7*water);
    col=thermal(t+heatK)*(.62+.5*sqrt(dayLum));
  }else if(uMode==1){
    // Night: moonlit Black Marble ground, lit cities.
    col=albedo*vec3(.010,.013,.026);
  }else{
    col=albedo*sunCol*lit*1.08;
    col*=mix(vec3(1),vec3(1.18,.88,.72),twilight*.5);
    // Sun glint on open water; on a flat map only its core, at the subsolar point.
    if(lighting&&water>0.){
      vec3 H=normalize(L+V);
      vec3 Nn=hasForce>.5?Ns:up;
      float nh=max(dot(Nn,H),0.);
      float fres=.02+.98*pow(1.-max(dot(V,H),0.),5.);
      // Breaking water scatters diffusely: foam removes the specular share it covers.
      float spec=(pow(nh,300.)*1.1+pow(nh,40.)*.018*(1.-uFlat))*smoothstep(0.,.1,mu)*(1.-foam);
      col+=water*sunCol*spec*(.35+fres)*(uFlat>.5?.5:1.);
    }
  }

  // City lights on the night side (natural) or everywhere (night mode); Black Marble's dim ground under them.
  if(uHas.z>.5&&(uMode==0||uMode==1)){
    vec3 n=textureGrad(uNight,uv,gx,gy).rgb;
    vec3 nGround=lin(n);
#ifdef DETAIL
    // The fine lights replace the base lights inside their window; transparent there means no lights.
    if(nightW.z>0.)n=mix(n,textureGrad(uFineImage,vec3(nightW.xy,1.),ngx,ngy).rgb,nightW.z);
#endif
    float city=smoothstep(.22,.62,dot(n,vec3(.33)))*smoothstep(-.06,.10,n.r-n.b);
    vec3 nl=lin(n);
    float dark=uMode==1?1.:(lighting?1.-smoothstep(-.14,.03,mu):0.);
    vec3 night=nl*city*vec3(1.30,1.02,.72)*(uMode==1?2.4:1.9)+nGround*(1.-city)*(uMode==1?.10:.035)*vec3(.55,.65,1.);
    col+=night*dark*(1.-flood);
  }

  // Direct sunlight shares a lunar shadow with the cloud deck; emission from the heat field, night lights and the
  // thermal palette stays independent of it.
  float ecl=1.;
  if(lighting&&mu>0.&&ocCasterCount>0&&(uMode==0||uMode==2)){
    const float q=${polarSquared};
    vec3 position=vec3(up.xy,q*up.z)*inversesqrt(1.-(1.-q)*up.z*up.z);
    ecl=.012+.988*ocVisibility(position);
  }

  // Clouds: the archived cloud image carried by the air. Each pixel reads the cloud from where the simulated wind
  // brought its air from (the back-traced displacement); still air leaves the image where it is. Clouds shadow the ground.
  float cloudA=0.;vec3 cloudCol=vec3(0);
  if(uClouds>0.&&(uMode==0||uMode==1)){
    bool moved=dot(back,back)>0.;
    vec3 cray=moved?ocAdvectedRay(up,east,north,back):up;
    vec2 cuv=moved?uvOf(cray):uv;
    float base=uHas.w>.5?textureGrad(uCloud,cuv,gx,gy).r:0.;
    // Past the cloud texture's own resolution, erode its bilinear edges into wisps.
    // The noise fades where its finest octave would be smaller than a few pixels, so it never sparkles.
    float wisp=smoothstep(350.,1400.,uScale.x)*(1.-smoothstep(.06,.16,2048.*max(length(gx),length(gy))));
    if(wisp>0.)base=clamp(base+(fbm(cuv*vec2(2048.,1024.))-.5)*.5*wisp,0.,1.);
    float dens=smoothstep(.10,.80,base);
    cloudA=clamp(dens*uClouds*uScale.z,0.,.97);
    // Shadow: the cloud a little towards the sun.
    if(lighting&&uMode==0&&uHas.w>.5){
      vec3 sray=normalize(cray+.0157*(L-dot(L,cray)*cray));
      float sd=smoothstep(.10,.80,textureGrad(uCloud,uvOf(sray),gx,gy).r)*uClouds*uScale.z;
      col*=1.-.4*sd*dayF;
    }
    cloudCol=uMode==1?vec3(.010,.013,.024):
      sunCol*(1.04*smoothstep(-.10,.35,sunUp))*mix(1.,.84,dens)+vec3(.0025,.003,.006);
  }
  col*=ecl;
  // Local material emission remains below the cloud deck. No heat is
  // sampled outside the interpolation footprint to create a halo.
  if(hasForce>.5 && uMode!=3 && heat>.01){
    col+=ocHotRock(heat)*(1.-water)*(uMode==2?.6:1.);
  }
  if(cloudA>0.)col=mix(col,cloudCol*ecl,cloudA);

  // Graticule: meridians fade where they crowd towards the poles.
  if(uGrid.x>0.){
    float s=uGrid.x;
    vec2 fw=max(vec2(fwLon,fwLat.x),1e-6);
    vec2 dist=abs(fract(ll/s+.5)-.5)*s/fw;
    float wLat=1.-smoothstep(.45,1.4,dist.y);
    float wLon=(1.-smoothstep(.45,1.4,dist.x))*smoothstep(7.,20.,s/fw.x);
    float major=max(1.-smoothstep(.45,1.6,abs(ll.y)/fw.y),(1.-smoothstep(.45,1.6,abs(ll.x)/fw.x))*smoothstep(7.,20.,s/fw.x));
    float g=max(max(wLat,wLon)*.22,major*.42);
    col=mix(col,vec3(.75,.85,1.)*(lighting?.25+.75*dayF:1.),g);
  }

  // Atmosphere: blue haze on the lit disc, brighter towards the limb, and a narrow warm band at the terminator.
  vec3 halo=vec3(0);float haloA=0.;
  if(uAtmosphere>.5){
    float atmLit=uMode==1?.18:lighting?smoothstep(-.22,.30,mu):1.;
    vec3 sky=vec3(.18,.40,1.)*(.03+atmLit)+vec3(1.,.40,.14)*twilight*.35;
#ifdef ORTHO
    float muV=sqrt(max(1.-min(rr,1.)*min(rr,1.),0.));
    float rim=pow(1.-muV,3.);
    col=mix(col,sky*.9,clamp(rim*.72+.05*atmLit,0.,.85));
    col+=sky*pow(1.-muV,8.)*.22;
    float t=max(rr-1.,0.)/uScale.w;
    haloA=exp(-t*3.4)*(1.-smoothstep(.75,1.,t))*(.10+.90*atmLit);
    halo=mix(vec3(.12,.30,1.),vec3(.45,.68,1.),exp(-t*5.))*(.10+.90*atmLit)+vec3(1.,.42,.18)*twilight*.45*exp(-t*6.);
#else
    col=mix(col,sky*.6,.05*atmLit);
#endif
  }

  col=soft(col);
  vec3 outC=srgb(col)+(hash(gl_FragCoord.xy+uDevice.z)-.5)/255.;
  vec3 haloC=srgb(halo);
  float a=cover+(1.-cover)*haloA;
  outColor=vec4(outC*cover+haloC*haloA*(1.-cover),a);
}
`
}
