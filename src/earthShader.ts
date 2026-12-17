// GLSL of the Earth canvas: one full-screen triangle whose fragments run an Orbcraft GPU inverse (orthographic, Equal
// Earth or Mercator) from the pixel to the body-fixed direction, then shade imagery, relief, the interactive forces
// and the atmosphere. Colour work happens in linear light and is encoded to sRGB once, premultiplied for a transparent
// canvas. Scientific inputs (Blue Marble, Black Marble, ETOPO) and the illustrative force fields are kept apart: the
// force layers only ever add to or tint the imagery, and the thermal mode is a display palette, not a measurement.
import {polarSquared} from './eclipse'
import {eclipseGLSL,eclipseUniformNames,inverseShader} from '@dajiaohuang/orbcraft/gpu'
import type {GlslInverse} from '@dajiaohuang/orbcraft/gpu'
import {surfaceTileShader} from './surfaceTiles'
import {earthDetailShader} from './earthDetailShader'

export const MAX_STORMS = 12

/** Uniform names read by `createEarth`; the probe variant uses the projection ones only. */
export const earthUniformNames = [
  ...eclipseUniformNames,
  'uScreen', 'uOrigin', 'uRotation', 'uDevice', 'uFlat', 'uSun', 'uLighting', 'uTime', 'uMode', 'uClouds',
  'uAtmosphere', 'uSeaLevel', 'uGrid', 'uScale', 'uHas', 'uDetail', 'uImagery', 'uStormCount', 'uStormCentre', 'uStormShape',
  'uDay', 'uNight', 'uCloud', 'uElevation', 'uDelta', 'uWave', 'uWind', 'uHeat', 'uShake', 'uTileAtlas', 'uTileIndex',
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
#define MAX_STORMS ${MAX_STORMS}
${eclipseGLSL}
const float PI=3.141592653589793;
const float TAU=6.283185307179586;
const float EARTH_M=6371008.8;
uniform vec3 uScreen;uniform vec2 uOrigin;uniform mat3 uRotation;
uniform vec3 uDevice; // device height, CSS pixels per device pixel, dither seed
uniform float uFlat;
uniform vec3 uSun;uniform float uLighting;uniform float uTime;uniform int uMode;uniform float uClouds;
uniform float uAtmosphere;uniform float uSeaLevel;uniform vec4 uGrid;uniform vec4 uScale;
uniform vec4 uHas; // overview elevation, forces, night lights, cloud imagery
uniform float uDetail;
uniform float uImagery; // 1 once a day image is resident
uniform int uStormCount;uniform vec4 uStormCentre[MAX_STORMS];uniform vec4 uStormShape[MAX_STORMS];
uniform sampler2D uDay;uniform sampler2D uNight;uniform sampler2D uCloud;uniform sampler2D uElevation;
uniform sampler2D uDelta;uniform sampler2D uWave;uniform sampler2D uWind;uniform sampler2D uHeat;uniform sampler2D uShake;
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
vec3 lavaGlow(float h,vec2 uv){
  vec2 p=uv*vec2(2600.,1300.);
  float n=fbm(p+vec2(uTime*.12,0.));
  float crack=1.-smoothstep(.0,.16,abs(n-.5));
  float hot=smoothstep(.05,.8,h);
  float e=hot*(.25+1.2*crack*crack)+smoothstep(.75,1.,h)*.8;
  vec3 c=mix(vec3(.50,.03,.0),vec3(1.,.36,.03),smoothstep(.3,.9,e));
  return mix(c,vec3(1.,.82,.42),smoothstep(1.,1.5,e))*e*1.6;}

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
    dayS=mix(seaS,landS,smoothstep(-1.,1.,h));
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

  float hasElev=uHas.x,hasForce=uHas.y;
  vec2 tex=vec2(1./1024.,1./512.);
  float e0=hasElev>.5?texture(uElevation,uv).r:mix(400.,-3800.,colourWater);
  // Hydro (spill levels), the fine DEM and basin zones, where the caller supplied them.
  float hasSpill=0.,seaNow=0.,seaThen=0.;int zone=0;
#ifdef DETAIL
  Ground ground=detailGround(rll);
  if(ground.level>0){e0=ground.h;hasElev=1.;}
  hasSpill=ground.hasSpill;
  seaNow=smoothstep(.4,.6,seaShare(ground.spill,ground.f,uSeaLevel));seaThen=smoothstep(.4,.6,seaShare(ground.spill,ground.f,0.));
  zone=basinZone(rll);
#endif
  float dh=hasForce>.5?texture(uDelta,uv).r:0.;
  // Far from the coast the DEM decides; near it the imagery draws the finer shoreline.
  float land0=mix(1.-colourWater,step(0.,e0),hasElev*smoothstep(120.,450.,abs(e0)));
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
  float exposed=(1.-land0)*max(wetThen-wetNow,0.);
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
    float k=110.;
    hx0=k*texture(uDelta,uv-vec2(tex.x,0)).r;hx1=k*texture(uDelta,uv+vec2(tex.x,0)).r;
    hy0=k*texture(uDelta,uv+vec2(0,tex.y)).r;hy1=k*texture(uDelta,uv-vec2(0,tex.y)).r;
    slope+=vec2((hx1-hx0)/(2.*tex.x*TAU*EARTH_M*cl),(hy1-hy0)/(2.*tex.y*PI*EARTH_M));
  }
  vec3 Nr=normalize(up-slope.x*east-slope.y*north);

  // Ocean surface from the illustrative wave field: shaded by slope, a pale crest line and foam.
  float wave=0.;vec2 wslope=vec2(0);vec3 wind=vec3(0);
  float heat=0.,shake=0.,glow=0.;
  if(hasForce>.5){
    wave=texture(uWave,uv).r;
    vec2 ft=vec2(1./512.,1./256.);
    wslope=vec2(texture(uWave,uv+vec2(ft.x,0)).r-texture(uWave,uv-vec2(ft.x,0)).r,
                texture(uWave,uv-vec2(0,ft.y)).r-texture(uWave,uv+vec2(0,ft.y)).r)/(vec2(cl,1.)*2.*ft*vec2(TAU,PI)*EARTH_M);
    vec2 w=texture(uWind,uv).rg;wind=w.x*east+w.y*north;
    heat=texture(uHeat,uv).r;
    shake=texture(uShake,uv).r;
    // A wide tap of the heat field: lava lights the ground, the sea and the clouds around it.
    vec2 gt=ft*vec2(3./cl,3.);
    glow=.25*(texture(uHeat,uv+vec2(gt.x,0)).r+texture(uHeat,uv-vec2(gt.x,0)).r+texture(uHeat,uv+vec2(0,gt.y)).r+texture(uHeat,uv-vec2(0,gt.y)).r);
  }
  vec3 Nw=normalize(up-9000.*(wslope.x*east+wslope.y*north));
  vec3 Lw=normalize(L+.45*normalize(north-east));
  float waveShade=clamp((dot(Nw,Lw)+.25)/(dot(up,Lw)+.25),.45,1.8);

  // Surface colour changes caused by the forces and the sea level.
  float rise=smoothstep(150.,2600.,dh)*(1.-water);
  albedo=mix(albedo,lin(vec3(.40,.34,.29)),rise*.6);
  albedo=mix(albedo,vec3(.80),smoothstep(3800.,5400.,total)*smoothstep(80.,900.,dh)*(1.-water));
  albedo=mix(albedo,lin(vec3(.10,.08,.075)),smoothstep(60.,1600.,-dh)*(1.-water)*.75);
  albedo=mix(albedo,lin(vec3(.55,.49,.40)),zone==0?exposed:0.);
  float floodDepth=max(uSeaLevel-total,0.);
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
  float crest=wave/(abs(wave)+3.);
  float slopeM=length(wslope);
  float foam=smoothstep(1.5e-5,8e-5,slopeM)*smoothstep(.4,3.,wave)*(.6+.4*vnoise(uv*vec2(6000.,3000.)+uTime));
  albedo=mix(albedo,albedo*(1.+.55*crest)+lin(vec3(.10,.30,.36))*max(crest,0.)*.25,water*hasForce);
  albedo=mix(albedo,vec3(.70,.80,.84),foam*water*.55);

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
    t+=heat*95.+glow*20.;
    col=thermal(t)*(.62+.5*sqrt(dayLum))+lin(vec3(1.,.92,.7))*smoothstep(.6,1.,heat)*.6;
  }else if(uMode==1){
    // Night: moonlit Black Marble ground, lit cities.
    col=albedo*vec3(.010,.013,.026);
  }else{
    col=albedo*sunCol*lit*1.08;
    col*=mix(vec3(1),vec3(1.18,.88,.72),twilight*.5);
    // Sun glint on open water; on a flat map only its core, at the subsolar point.
    if(lighting&&water>0.){
      vec3 H=normalize(L+V);
      vec3 Nn=normalize(mix(up,Nw,hasForce));
      float nh=max(dot(Nn,H),0.);
      float fres=.02+.98*pow(1.-max(dot(V,H),0.),5.);
      float spec=(pow(nh,300.)*1.1+pow(nh,40.)*.018*(1.-uFlat))*smoothstep(0.,.1,mu);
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

  // Clouds: drifting imagery, swirled about each storm into spiral bands, shadowing the ground.
  float cloudA=0.;
  if(uClouds>0.&&(uMode==0||uMode==1)){
    vec2 cuv=uv+vec2(uTime*.00025,0.);
    if(hasForce>.5)cuv-=vec2(dot(wind,east)/cl,-dot(wind,north))*vec2(1./TAU,1./PI)*1.6e-4*uScale.y;
    float base=uHas.w>.5?textureGrad(uCloud,cuv,gx,gy).r:0.;
    // Past the cloud texture's own resolution, erode its bilinear edges into wisps.
    // The noise fades where its finest octave would be smaller than a few pixels, so it never sparkles.
    float wisp=smoothstep(350.,1400.,uScale.x)*(1.-smoothstep(.06,.16,2048.*max(length(gx),length(gy))));
    if(wisp>0.)base=clamp(base+(fbm(cuv*vec2(2048.,1024.))-.5)*.5*wisp,0.,1.);
    float dens=smoothstep(.10,.80,base);
    for(int i=0;i<MAX_STORMS;i++){
      if(i>=uStormCount)break;
      vec3 c=uStormCentre[i].xyz;vec4 s=uStormShape[i];
      float a=acos(clamp(dot(up,c),-1.,1.))/s.x;
      if(a>1.9)continue;
      vec3 se=normalize(cross(vec3(0,0,1),c)+vec3(1e-5,0,0));vec3 sn=cross(c,se);
      vec2 xy=vec2(dot(up,se),dot(up,sn));
      float th=atan(xy.y,xy.x),spin=s.z;
      // Logarithmic spiral bands that trail outwards against the rotation, broken up by real cloud texture.
      float swirl=spin*(uTime*.30+1.9/(a+.22));
      vec2 rot=vec2(cos(swirl)*xy.x-sin(swirl)*xy.y,sin(swirl)*xy.x+cos(swirl)*xy.y);
      vec2 suv=uvOf(normalize(c+rot.x*se*1.4+rot.y*sn*1.4));
      float tex2=uHas.w>.5?textureGrad(uCloud,suv,gx,gy).r:.6;
      float turb=fbm(rot*vec2(180.)+vec2(i*7));
      float arm=.5+.5*sin(2.*th-spin*(4.8*log(a+.05)+uTime*.8)+3.*turb);
      float core=smoothstep(.8,.25,a);
      float body=smoothstep(1.9,.6,a)*mix(smoothstep(.25,.85,arm)*(.45+.75*tex2),1.,core)*(.65+.5*turb);
      body+=exp(-pow((a-.2)/.06,2.))*.5;
      body*=smoothstep(.07,.15,a)*clamp(s.y/40.,.3,1.15);
      dens=max(dens,clamp(body,0.,1.));
    }
    cloudA=clamp(dens*uClouds*uScale.z,0.,.97);
    // Shadow: the cloud a little towards the sun.
    if(lighting&&uMode==0&&uHas.w>.5){
      vec2 sh=vec2(dot(L,east)/cl,-dot(L,north))*vec2(1./TAU,1./PI)*.0025;
      float sd=smoothstep(.10,.80,textureGrad(uCloud,cuv+sh,gx,gy).r)*uClouds*uScale.z;
      col*=1.-.4*sd*dayF;
    }
    vec3 cloudCol=uMode==1?vec3(.010,.013,.024):
      sunCol*(1.04*smoothstep(-.10,.35,sunUp))*mix(1.,.84,dens)+vec3(.0025,.003,.006);
    col=mix(col,cloudCol,cloudA);
  }

  // Direct sunlight and cloud cover share a lunar shadow. Keep emission
  // from the heat field, night lights and the thermal palette independent.
  if(lighting&&mu>0.&&ocCasterCount>0&&(uMode==0||uMode==2)){
    const float q=${polarSquared};
    vec3 position=vec3(up.xy,q*up.z)*inversesqrt(1.-(1.-q)*up.z*up.z);
    col*=.012+.988*ocVisibility(position);
  }
  // Molten rock, impact melt and their glow, unaffected by sunlight; the glow also lights nearby cloud.
  if(hasForce>.5&&uMode!=3){
    float k=uMode==2?.6:1.;
    if(heat>.01){
      float cover2=1.-cloudA*.8;
      // On land a dark basalt crust with glowing cracks; at sea, steam over a dim red.
      float crustK=smoothstep(.04,.35,heat)*(1.-water)*cover2;
      col=mix(col,lin(vec3(.07,.05,.045))*(lighting?.2+.8*dayF:.3),crustK*.85);
      col=mix(col,vec3(.55,.56,.58)*(.06+.94*dayF),smoothstep(.05,.6,heat)*water*(1.-land0)*.55*cover2);
      col+=lavaGlow(heat,uv)*mix(1.,.25,water)*cover2*k;
    }
    col+=vec3(1.,.30,.05)*glow*glow*(.22+cloudA*.8)*k;
  }
  // Seismic rings: a restrained amber shimmer where the ground shakes.
  if(shake>.005){
    float ring=smoothstep(.02,.35,shake)*(.6+.4*sin(uTime*24.+shake*40.));
    col=col*(1.+.22*ring)+lin(vec3(1.,.72,.38))*ring*.025*(1.-water*.6);
  }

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
