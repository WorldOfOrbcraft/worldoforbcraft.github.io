// GLSL of the Earth canvas's detail layers (see earthDetail.ts). Exact cells are read with texelFetch and
// interpolated here: hydro heights and spill levels as integers (RG16I), the fine DEM as 32-bit floats (R32F), basin
// zones as R8UI. Each window maps a body-fixed longitude/latitude to cell coordinates with the antimeridian wrapped,
// so a window may cross it. A missing cell (hydro −32768, fine stand-in −1e30) makes the point fall back to the next
// coarser layer; the fine window and the regional hydro window feather into the coarser one near their edges.

/** Uniforms read by `createEarth` when the detail variant links. */
export const earthDetailUniformNames = [
  'uHydro', 'uRegional', 'uFine', 'uFineImage', 'uBasin', 'uBox', 'uGridSz', 'uBasinLevels', 'uImageInfo', 'uRef', 'uFineSourceM',
] as const

export const earthDetailShader = `
uniform highp isampler2D uHydro;uniform highp isampler2D uRegional;uniform highp sampler2D uFine;
uniform mediump sampler2DArray uFineImage;uniform highp usampler2D uBasin;
// Per slot (0 hydro, 1 regional, 2 fine, 3 day, 4 night, 5 basin): edges west, south, east, north in degrees relative
// to the reference point (the view centre), and width, height, present, wraps (a whole-globe grid).
uniform vec4 uBox[6];uniform vec4 uGridSz[6];
uniform vec4 uRef; // cos, sin of the reference longitude; cos, sin of its latitude
uniform float uFineSourceM; // spacing of the fine window's source samples (it may repeat them), metres
uniform vec2 uBasinLevels;
uniform vec4 uImageInfo; // imagery layer width, height; base day and night degrees per pixel

// Longitude and latitude of a direction relative to the reference point, degrees. Both are small angles near the
// view, so float32 keeps them to a few centimetres there, where absolute degrees would step by metres.
vec2 refOffset(vec3 d){
  float r=length(d.xy);
  float dLon=atan(dot(d.xy,vec2(-uRef.y,uRef.x)),dot(d.xy,uRef.xy));
  float dLat=atan(d.z*uRef.z-r*uRef.w,r*uRef.z+d.z*uRef.w);
  return degrees(vec2(dLon,dLat));
}
// Cell coordinates of a point (relative degrees) in window k (x east, y south, cell centres at .5); z is 1 inside it.
vec3 dCell(int k,vec2 ll){
  vec4 b=uBox[k];vec4 g=uGridSz[k];
  float dx=ll.x-b.x;dx-=360.*floor(dx/360.);
  vec2 f=vec2(dx/max(b.z-b.x,1e-9),(b.w-ll.y)/max(b.w-b.y,1e-9));
  bool inside=g.z>.5&&f.x>=0.&&f.x<=1.&&f.y>=0.&&f.y<=1.;
  return vec3(f*g.xy,inside?1.:0.);
}
// 0 on the window's edge, 1 from 'cells' cells inside it.
float dEdge(int k,vec2 c,float cells){
  vec2 s=uGridSz[k].xy;
  if(uGridSz[k].w>.5)return 1.;
  return smoothstep(0.,cells,min(min(c.x,s.x-c.x),min(c.y,s.y-c.y)));
}
ivec2 hTexel(int k,ivec2 p){
  ivec2 s=ivec2(uGridSz[k].xy);
  if(uGridSz[k].w>.5)p.x=p.x<0?p.x+s.x:(p.x>=s.x?p.x-s.x:p.x);
  p=clamp(p,ivec2(0),s-1);
  return k==0?texelFetch(uHydro,p,0).rg:texelFetch(uRegional,p,0).rg;
}
float spillOf(int s){return s==-32768?32767.:float(s);}
// Bilinear height of the four cells around c, their spill levels (missing counts as unreached) and the bilinear
// weights; false if any of them has no height.
bool hydroAt(int k,vec2 c,out float h,out vec4 spill,out vec2 f){
  vec2 q=c-.5,fl=floor(q);ivec2 i=ivec2(fl);f=q-fl;
  ivec2 a=hTexel(k,i),b=hTexel(k,i+ivec2(1,0)),d=hTexel(k,i+ivec2(0,1)),e=hTexel(k,i+ivec2(1,1));
  h=0.;spill=vec4(32767.);
  if(min(min(a.x,b.x),min(d.x,e.x))==-32768)return false;
  h=mix(mix(float(a.x),float(b.x),f.x),mix(float(d.x),float(e.x),f.x),f.y);
  spill=vec4(spillOf(a.y),spillOf(b.y),spillOf(d.y),spillOf(e.y));
  return true;
}
// Share of the open sea at level L around a point: the bilinear blend of the four cells' "spill <= L". It is 1 inside
// connected cells, 0 inside closed ones, and its 0.5 contour runs between them (the 60″ grid's connectivity limit).
float seaShare(vec4 spill,vec2 f,float L){
  vec4 s=step(spill,vec4(L));
  return mix(mix(s.x,s.y,f.x),mix(s.z,s.w,f.x),f.y);
}
float fTexel(ivec2 p){return texelFetch(uFine,clamp(p,ivec2(0),ivec2(uGridSz[2].xy)-1),0).r;}
bool fineAt(vec2 c,out float h){
  vec2 q=c-.5,fl=floor(q),f=q-fl;ivec2 i=ivec2(fl);
  float a=fTexel(i),b=fTexel(i+ivec2(1,0)),d=fTexel(i+ivec2(0,1)),e=fTexel(i+ivec2(1,1));
  h=0.;
  if(min(min(a,b),min(d,e))<-1e29)return false;
  h=mix(mix(a,b,f.x),mix(d,e,f.x),f.y);
  return true;
}
// Levels: 3 fine DEM, 2 regional hydro (60″), 1 hydro overview (600″), 0 none.
bool levelAt(int lv,vec2 ll,out float h){
  vec4 s;vec2 f;h=0.;
  if(lv==3){vec3 c=dCell(2,ll);return c.z>.5&&fineAt(c.xy,h);}
  int k=lv==2?1:0;vec3 c=dCell(k,ll);
  return c.z>.5&&hydroAt(k,c.xy,h,s,f);
}
float levelCellM(int lv){
  int k=lv==3?2:(lv==2?1:0);
  float m=(uBox[k].w-uBox[k].y)/max(uGridSz[k].y,1.)*(PI/180.)*EARTH_M;
  return lv==3?max(m,uFineSourceM):m;
}

struct Ground{float h;vec4 spill;vec2 f;float hasSpill;int level;int coarse;float fineW;};
// The best height at a point and the spill levels of the finest hydro grid there.
Ground detailGround(vec2 ll){
  Ground g=Ground(0.,vec4(32767.),vec2(0),0.,0,0,0.);
  float h;vec4 s;vec2 f;
  vec3 c=dCell(0,ll);
  if(c.z>.5&&hydroAt(0,c.xy,h,s,f)){g.h=h;g.spill=s;g.f=f;g.hasSpill=1.;g.level=1;}
  c=dCell(1,ll);
  if(c.z>.5&&hydroAt(1,c.xy,h,s,f)){
    float w=g.level==1?dEdge(1,c.xy,4.):1.;
    g.h=mix(g.h,h,w);
    if(w>=.5){g.spill=s;g.f=f;g.hasSpill=1.;}
    g.level=2;
  }
  g.coarse=g.level;
  c=dCell(2,ll);
  if(c.z>.5&&fineAt(c.xy,h)){g.fineW=g.level>0?dEdge(2,c.xy,8.):1.;g.h=mix(g.h,h,g.fineW);g.level=3;}
  return g;
}
// Gradient (east, north) of one level, over a step of at least one of its cells and one screen pixel.
bool levelSlope(int lv,vec2 ll,float pixM,float cl,out vec2 g){
  float stepM=max(levelCellM(lv),pixM);
  float dLat=degrees(stepM/EARTH_M),dLon=dLat/cl;
  float e,w,n,s;g=vec2(0);
  if(!levelAt(lv,ll+vec2(dLon,0.),e)||!levelAt(lv,ll-vec2(dLon,0.),w)||!levelAt(lv,ll+vec2(0.,dLat),n)||!levelAt(lv,ll-vec2(0.,dLat),s))return false;
  g=vec2(e-w,n-s)/(2.*stepM);
  return true;
}
// Slope of the finest level whose four taps all hold data; feathered into the coarser one at the fine window's edge.
bool detailSlope(Ground g,vec2 ll,float pixM,float cl,out vec2 slope,out float cellM){
  slope=vec2(0);cellM=0.;
  for(int lv=3;lv>=1;lv--){
    if(lv>g.level)continue;
    vec2 s;
    if(!levelSlope(lv,ll,pixM,cl,s))continue;
    cellM=levelCellM(lv);
    if(lv==3&&g.fineW<1.&&g.coarse>0){vec2 s2;if(levelSlope(g.coarse,ll,pixM,cl,s2)){s=mix(s2,s,g.fineW);cellM=mix(levelCellM(g.coarse),cellM,g.fineW);}}
    slope=s;
    return true;
  }
  return false;
}
int basinZone(vec2 ll){
  vec3 c=dCell(5,ll);
  if(c.z<.5)return 0;
  uint z=texelFetch(uBasin,clamp(ivec2(c.xy),ivec2(0),ivec2(uGridSz[5].xy)-1),0).r;
  return z==1u?1:(z==2u?2:0);
}
// Normalised array-layer coordinates of image window k (3 day, 4 night), and its weight: inside, feathered at the edge,
// and only where the window resolves finer than the base imagery.
vec3 imageUV(int k,vec2 ll,float baseDeg){
  vec3 c=dCell(k,ll);vec2 s=max(uGridSz[k].xy,vec2(1));
  float w=c.z*dEdge(k,c.xy,max(4.,.03*min(s.x,s.y)));
  float pix=(uBox[k].w-uBox[k].y)/s.y;
  w*=smoothstep(.8,1.5,baseDeg/max(pix,1e-9));
  return vec3(c.xy/max(uImageInfo.xy,vec2(1)),w);
}
`
