// Obsidian Studio / Storm Folio. Isolated-world appearance only. No page-content reads.
// Original V8/V5 Passing Squall relief and artwork. Public-domain paintings:
// Evelyn De Morgan, The Storm Spirits (c. 1900); Albert Bierstadt, A Storm in the
// Rocky Mountains, Mt. Rosalie (1866); Johannes Vermeer, The Geographer (1668–69).
// Art is packaged separately so loading the content script never parses image bytes.
(() => {
'use strict';
const w = window;
const key = 'obsidianStudioVisualPrefsV1';
const ff = typeof browser !== 'undefined' ? browser : null;
const api = ff?.storage ? ff : (typeof chrome !== 'undefined' ? chrome : null);
if (w.top !== w || !api?.storage?.local || !api.storage.onChanged || !document.documentElement) return;
const sentinel = Symbol.for('obsidianStudio.visual.v1.loaded');
// The manifest injects into the extension's isolated world, not the host's main world.
if (globalThis[sentinel]) return;
Object.defineProperty(globalThis, sentinel, {value:true});
const ART={hero:api.runtime.getURL('appearance/art/hero.jpg'),scholar:api.runtime.getURL('appearance/art/scholar.jpg'),back:api.runtime.getURL('appearance/art/back.jpg')};
function stormRenderer(canvas, onChange) {
const pendingImages=new Set(),resources={Shader:new Set(),Program:new Set(),Texture:new Set(),Buffer:new Set()};
let dead=false,generation=0,loading=false;
function allocate(kind,...args){
  const item=gl['create'+kind](...args);if(!item)throw Error('WebGL resource unavailable');
  resources[kind].add(item);return item;
}
function releaseOne(kind,item){
  if(!item||!resources[kind].delete(item))return;
  try{gl?.['delete'+kind](item)}catch(_){}
}
function release(lose=false){
  generation++;ready=false;loading=false;lastHealth=-Infinity;
  for(const cancel of [...pendingImages])cancel();
  for(const [kind,items] of Object.entries(resources))for(const item of [...items])releaseOne(kind,item);
  if(lose){try{gl?.getExtension('WEBGL_lose_context')?.loseContext()}catch(_){}}
  maskData=null;maskTex=noiseTex=null;program=objectProgram=mistProgram=null;deviceMesh=null;
  layers={};textures={};lastMatrices=null;
  if(lose)gl=null;
}
const C=5.2,FOV=44*Math.PI/180,TAN=Math.tan(FOV/2);
const HERO_ASPECT=3840/2618;
let maskData=null;let gl=null,program=null,objectProgram=null,mistProgram=null,maskTex=null,noiseTex=null,ready=false,error='',textures={},layers={},deviceMesh=null;
let lastState={time:0,x:0,y:0,chapter:0,progress:0,dolly:0},lastMatrices=null,lastHealth=-Infinity;
const cl=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
const lerp=(a,b,t)=>a+(b-a)*t;
const ease=t=>t*t*(3-2*t);
const vec=(x=0,y=0,z=0)=>[x,y,z];
const add=(a,b)=>a.map((n,i)=>n+b[i]),sub=(a,b)=>a.map((n,i)=>n-b[i]),mul=(a,k)=>a.map(n=>n*k);
const dot=(a,b)=>a.reduce((n,x,i)=>n+x*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm=a=>mul(a,1/Math.max(1e-8,Math.hypot(...a)));
function multiply(a,b){const p=new Float32Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)p[c*4+r]+=a[k*4+r]*b[c*4+k];return p;}
function perspective(aspect,near=.1,far=30){let f=1/TAN;return new Float32Array([f/aspect,0,0,0,0,f,0,0,0,0,(far+near)/(near-far),-1,0,0,2*far*near/(near-far),0]);}
function lookAt(eye,target){const z=norm(sub(eye,target)),x=norm(cross([0,1,0],z)),y=cross(z,x);return new Float32Array([x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-dot(x,eye),-dot(y,eye),-dot(z,eye),1]);}
function translation(x,y,z){return new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,x,y,z,1]);}
function rotateX(a){let c=Math.cos(a),s=Math.sin(a);return new Float32Array([1,0,0,0,0,c,s,0,0,-s,c,0,0,0,0,1]);}
function rotateY(a){let c=Math.cos(a),s=Math.sin(a);return new Float32Array([c,0,-s,0,0,1,0,0,s,0,c,0,0,0,0,1]);}
function rotateZ(a){let c=Math.cos(a),s=Math.sin(a);return new Float32Array([c,s,0,0,-s,c,0,0,0,0,1,0,0,0,0,1]);}
function project(m,p){const [x,y,z]=p;const q=[m[0]*x+m[4]*y+m[8]*z+m[12],m[1]*x+m[5]*y+m[9]*z+m[13],m[2]*x+m[6]*y+m[10]*z+m[14],m[3]*x+m[7]*y+m[11]*z+m[15]];return[(q[0]/q[3]+1)*.5*canvas.width,(1-q[1]/q[3])*.5*canvas.height];}
const VERT=`
attribute vec3 uvz;attribute vec4 flow;
uniform mat4 vp;
uniform vec4 framing;uniform vec4 weather,cloth;uniform mediump vec4 accents;
varying vec2 uv;
varying float depth;varying vec3 localWeather;
void main(){
  uv=uvz.xy;depth=uvz.z;
  float d=5.2-depth;
  vec3 world=vec3((uv.x-framing.z)*framing.x*d,(framing.w-uv.y)*framing.y*d,depth);
  float cx=(uv.x-weather.x)*5.2,sx=(uv.x-weather.z)*4.1;
  float cloud=flow.x*weather.y*exp(-cx*cx);
  float sea=flow.y*weather.w*exp(-sx*sx);
  float falling=flow.y*accents.z*(1.-smoothstep(.074,.16,uv.x));
  sea=max(sea,falling);
  float leftHem=flow.z*cloth.x,farHem=flow.w*(cloth.y*.74+cloth.z*.26);
  // Relief deformation only in smooth, explicitly bounded regions. No
  // artistic silhouettes are extracted and no face, skin or hand is warped.
  float outward=clamp((uv.x-.50)*2.4,-1.,1.)*smoothstep(.07,.20,uv.x);
  world.x+=cloud*.064+sea*outward*.042+leftHem*.017-farHem*.015;
  world.y+=cloud*.014-sea*.050+leftHem*.013+farHem*.014;
  world.z+=cloud*.031+sea*.069+leftHem*.015+farHem*.016;
  localWeather=vec3(cloud,sea,leftHem+farHem);
  gl_Position=vp*vec4(world,1.);
}`;
const TRANSITION=`
uniform sampler2D pigment;
uniform vec2 resolution;
uniform float reveal;
float revealAlpha(){
  if(reveal<0.)return 1.;
  if(reveal<=.001)return 0.;
  if(reveal>=.999)return 1.;
  vec2 p=gl_FragCoord.xy/resolution;
  float broad=texture2D(pigment,vec2(p.x*.62,.40)).r-.5;
  float middle=texture2D(pigment,vec2(p.x*2.7,p.y*.80+.15)).g-.5;
  float grain=texture2D(pigment,p*vec2(4.0,2.2)).b-.5;
  float envelope=sin(3.14159*reveal);
  float roughness=(broad*.12+middle*.053+grain*.024)*envelope;
  // Asymmetrical broad ink blooms advance from the rising pigment edge at
  // different points, before coalescing. The edge is not a horizontal wipe.
  float l=clamp(reveal/.73,0.,1.),r=clamp((reveal-.11)/.79,0.,1.);
  float le=sin(3.14159*l),ri=sin(3.14159*r);
  float d1=(p.x-.19)*3.6,d2=(p.x-.78)*3.9;
  float islands=.185*exp(-d1*d1)*le+.203*exp(-d2*d2)*ri;
  float diagonal=.155*(p.x-.5)*envelope;
  float ink=(reveal*1.30-.15)-p.y+islands+diagonal+roughness;
  return smoothstep(-.060,.060,ink);
}`;
const FRAG=`
precision mediump float;
uniform sampler2D imageTex,regions;
uniform float region;
uniform vec3 tint;
uniform vec4 shadow,optics,accents;
varying vec2 uv;
varying float depth;varying vec3 localWeather;
${TRANSITION}
void main(){
  float a=1.;
  if(region>=0.){
    vec4 m=texture2D(regions,uv);
    float rock=m.a, right=m.g*(1.-rock), left=m.r*(1.-rock)*(1.-m.g);
    float center=m.b*(1.-rock)*(1.-m.g)*(1.-m.r);
    if(region<.5)a=(1.-rock)*(1.-m.g)*(1.-m.r)*(1.-m.b);
    else if(region<1.5)a=center;
    else if(region<2.5)a=left;
    else if(region<3.5)a=right;
    else a=rock;
  }
  if(a<.008)discard;
  float gate=revealAlpha();if(gate<.008)discard;
  vec3 art=texture2D(imageTex,uv).rgb;
  float cloud=localWeather.x,water=localWeather.y;
  // Advect original painted pigment inside safe regions, rather than
  // globally panning or generating water. Two offset phases cross-fade at
  // reset; both flow down/outward, never reverse like a pendulum.
  if(cloud>.008){
    vec2 shift=vec2(-.012,.003)*cloud;
    vec3 drift=texture2D(imageTex,uv+shift).rgb;
    art=mix(art,drift,cloud*.58);
  }
  if(water>.008){
    float outwards=clamp((uv.x-.50)*2.7,-1.,1.)*smoothstep(.065,.20,uv.x);
    float down=mix(.050,.032,smoothstep(.085,.20,uv.x));
    vec2 direction=vec2(outwards*.028,down)*water;
    vec3 a0=texture2D(imageTex,uv-direction*optics.x).rgb;
    vec3 a1=texture2D(imageTex,uv-direction*optics.y).rgb;
    vec3 carried=mix(a0,a1,optics.z);
    art=mix(art,carried,clamp(water*.95,0.,.95));
    float foam=smoothstep(.40,.82,dot(art,vec3(.299,.587,.114)));
    art+=vec3(.15,.18,.145)*foam*water*accents.y*(1.-art);
  }
  // Chiaroscuro follows only the visible lunar bank and the existing
  // golden/wet pigment near the storm's hand and rock; no global exposure.
  if(optics.w>.002&&uv.x<.24&&uv.y<.24){
    vec2 moon=(uv-vec2(.071,.077))/vec2(.102,.087);
    float aperture=exp(-dot(moon,moon)*1.7)*optics.w;
    float pale=smoothstep(.29,.78,dot(art,vec3(.299,.587,.114)));
    art+=vec3(.17,.133,.086)*aperture*pale*(1.-art);
  }
  if(accents.x>.002&&uv.x>.47&&uv.x<.73&&uv.y>.48&&uv.y<.77){
    vec2 wet=(uv-vec2(.600,.651))/vec2(.082,.103);
    float reflection=exp(-dot(wet,wet)*1.5)*accents.x;
    float gold=smoothstep(.045,.24,art.r-art.b)*smoothstep(.24,.58,art.g);
    art+=vec3(.085,.066,.034)*reflection*(.3+.7*gold)*(1.-art);
  }
  art*=tint;
  if(shadow.w>0.){
    vec2 s=(uv-shadow.xy)/vec2(shadow.z,shadow.z*.40);
    float contact=exp(-dot(s,s)*1.8)*shadow.w;
    art*=1.-contact;
  }
  gl_FragColor=vec4(art,a*gate);
}`;
`/* A tiny set of localized, source-textured pigment veils in actual depth.
   The view-depth test hides them under nearer bodies/rock. Guard weights
   soften the intersection with the continuous relief; there are no cutouts. */`;
const MIST_VERT=`
attribute vec3 uvz;attribute vec4 flow;
uniform mat4 vp;uniform vec4 framing;
varying vec2 uv;varying float guard;
void main(){
 uv=uvz.xy;guard=flow.x;float d=5.2-uvz.z;
 vec3 world=vec3((uv.x-framing.z)*framing.x*d,(framing.w-uv.y)*framing.y*d,uvz.z);
 gl_Position=vp*vec4(world,1.);
}`;
const MIST_FRAG=`
precision mediump float;
uniform sampler2D imageTex;
uniform vec4 bank;uniform vec4 mistParams;
varying vec2 uv;varying float guard;
${TRANSITION}
void main(){
 if(guard<.003)discard;
 float gate=revealAlpha();if(gate<.008)discard;
 // Source-space cloud contour with low-frequency irregular pigment bristles.
 float kind=mistParams.x, strength=mistParams.y, phase=mistParams.z;
 float slant=mistParams.w;
 vec2 q=(uv-bank.xy)/bank.zw;
 q.y-=q.x*slant;
 vec2 nUV=clamp(vec2(.47+q.x*.16+phase*.025,.53+q.y*.19),.015,.985);
 vec3 n=texture2D(pigment,nUV).rgb;
 float edge=q.x*q.x+(q.y+(n.r-.50)*.32)*(q.y+(n.r-.50)*.32);
 float density=(1.-smoothstep(.12,1.10,edge))*( .63+.37*n.g);
 float wisp=1.-smoothstep(.22,1.36,(q.x+.26)*(q.x+.26)+(q.y-.36+(n.b-.5)*.13)*(q.y-.36+(n.b-.5)*.13));
 float alpha=max(density,wisp*.32)*strength*guard;
 if(alpha<.006)discard;
 vec2 sampleUV;vec3 tone;
 if(kind<.5){
   // Original slate/pink cloud bank immediately below the visible moon.
   sampleUV=vec2(.073+clamp(q.x,-1.,1.)*.058+phase*.009,.158+clamp(q.y,-1.,1.)*.033);
   tone=vec3(.28,.30,.33);
 }else if(kind<1.5){
   // Original hazy painted sky between the first two spirits.
   sampleUV=vec2(.380+clamp(q.x,-1.,1.)*.024+(phase-.5)*.004,.257+clamp(q.y,-1.,1.)*.020);
   tone=vec3(.36,.33,.34);
 }else{
   // Actual sea-foam pigment, not procedural white smoke or particles.
   sampleUV=vec2(.398+clamp(q.x,-1.,1.)*.033-(phase-.5)*.004,.857+clamp(q.y,-1.,1.)*.026);
   tone=vec3(.62,.64,.60);
 }
 vec3 source=texture2D(imageTex,sampleUV).rgb;
 vec3 color=mix(source,tone,kind<1.5?.24:.26);
 if(kind>1.5){float pale=smoothstep(.33,.75,dot(source,vec3(.299,.587,.114)));alpha*=.58+.42*pale;}
 gl_FragColor=vec4(color,alpha*gate);
}`;
const OBJECT_VERT=`
attribute vec3 vertex,normal;
uniform mat4 vp,model;
varying vec3 world,n;
void main(){vec4 p=model*vec4(vertex,1.);world=p.xyz;n=normalize((model*vec4(normal,0.)).xyz);gl_Position=vp*p;}
`;
const OBJECT_FRAG=`
precision mediump float;
uniform vec3 color,eye;
uniform float rough,material;
varying vec3 world,n;
${TRANSITION}
void main(){
  float gate=revealAlpha();if(gate<.008)discard;
  vec3 N=normalize(n),V=normalize(eye-world);
  vec3 L=normalize(vec3(-.65,.83,1.0));
  vec3 H=normalize(V+L);
  float diffuse=max(0.,dot(N,L)),grazing=pow(1.-max(0.,dot(N,V)),3.);
  float spec=pow(max(0.,dot(N,H)),mix(92.,22.,rough));
  vec3 r=reflect(-V,N);
  float q=(r.y+.21*r.x-.48)*5.;
  float softbox=exp(-q*q)*(.35+.65*smoothstep(-.8,.3,-r.x));
  float shade=.36+.64*diffuse;
  vec3 body=color*shade+vec3(.038,.017,.022);
  vec3 reflection=vec3(1.,.82,.73)*(spec*.51+softbox*(.095+.14*grazing));
  if(material>.5)reflection*=1.5;
  vec3 c=body+reflection+vec3(.23,.07,.12)*grazing*.22;
  gl_FragColor=vec4(c,gate);
}`;
function shader(kind,src){const s=allocate("Shader",kind);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;}
function createProgram(vs,fs,attrs,uniforms){
  const p=allocate("Program"),v=shader(gl.VERTEX_SHADER,vs),f=shader(gl.FRAGMENT_SHADER,fs);
  gl.attachShader(p,v);gl.attachShader(p,f);gl.linkProgram(p);releaseOne("Shader",v);releaseOne("Shader",f);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));
  return {p,a:Object.fromEntries(attrs.map(n=>[n,gl.getAttribLocation(p,n)])),u:Object.fromEntries(uniforms.map(n=>[n,gl.getUniformLocation(p,n)]))};
}
function newTexture(image,unit=0){
  const t=allocate("Texture");gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,t);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  if(image.data)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,image.w,image.h,0,gl.RGBA,gl.UNSIGNED_BYTE,image.data);
  else gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
  return t;
}
function loadImage(url){return new Promise((resolve,reject)=>{
  const im=new Image();const cancel=()=>{im.onload=im.onerror=null;pendingImages.delete(cancel);reject(Error('Artwork load cancelled'));};
  pendingImages.add(cancel);
  // Extension resources used as WebGL textures need a CORS-enabled image.
  im.crossOrigin='anonymous';
  im.decoding='async';
  im.onload=()=>{pendingImages.delete(cancel);im.onload=im.onerror=null;resolve(im);};
  im.onerror=()=>{pendingImages.delete(cancel);im.onload=im.onerror=null;reject(Error('Artwork unavailable'));};
  im.src=url;
  if(im.complete&&im.naturalWidth>0){pendingImages.delete(cancel);im.onload=im.onerror=null;resolve(im);}
});}

// Hand-authored masks are defined in source-painting proportions, using
// the actual contours of The Storm Spirits rather than rectangular crops.
const outlines=[
  // Gold spirit and her sweeping veil. Face, limbs and draped figure move together.
  'M .000 .263 C .012 .231 .032 .218 .054 .229 C .091 .252 .125 .264 .158 .240 C .173 .222 .184 .220 .201 .207 C .180 .196 .155 .186 .155 .158 C .148 .132 .169 .114 .151 .084 C .171 .071 .192 .071 .207 .050 C .220 .039 .239 .064 .255 .050 C .276 .058 .302 .082 .294 .113 C .306 .139 .294 .161 .294 .182 C .315 .189 .329 .216 .324 .237 C .335 .264 .344 .300 .340 .333 C .347 .379 .344 .433 .335 .479 C .330 .517 .321 .535 .305 .530 C .305 .573 .325 .605 .324 .643 C .340 .692 .339 .740 .350 .795 C .356 .820 .352 .838 .336 .842 C .325 .850 .317 .830 .312 .808 C .284 .762 .269 .751 .244 .714 C .228 .747 .226 .773 .221 .781 C .212 .794 .206 .775 .203 .752 C .198 .728 .184 .695 .165 .677 C .136 .651 .120 .618 .119 .584 C .108 .542 .121 .500 .146 .467 C .152 .448 .169 .426 .184 .410 C .170 .388 .153 .360 .153 .336 C .149 .321 .162 .295 .166 .277 C .122 .303 .090 .296 .059 .281 C .042 .268 .033 .250 .027 .275 C .018 .288 .005 .288 .000 .276 Z',
  // Coral spirit, magenta wings and arms: one continuous cutout at a nearer depth.
  'M .622 .000 C .661 .044 .686 .090 .701 .132 C .711 .149 .716 .173 .708 .204 C .698 .242 .700 .281 .710 .306 C .720 .336 .702 .365 .691 .390 C .678 .415 .658 .452 .641 .475 C .621 .487 .612 .470 .614 .490 C .617 .510 .639 .514 .654 .525 C .673 .521 .687 .500 .699 .475 C .724 .453 .743 .438 .750 .422 C .738 .470 .743 .520 .739 .573 C .735 .613 .728 .641 .753 .678 C .764 .696 .778 .707 .779 .748 C .778 .792 .774 .843 .772 .876 C .760 .891 .746 .908 .756 .922 C .765 .930 .782 .916 .799 .905 C .814 .898 .824 .884 .824 .858 C .835 .826 .847 .780 .849 .740 C .864 .772 .886 .788 .911 .794 C .936 .810 .943 .784 .938 .751 C .932 .721 .924 .688 .922 .654 C .933 .637 .948 .604 .951 .566 C .948 .537 .936 .513 .930 .481 C .947 .489 .966 .489 .983 .480 C .997 .476 1 .465 1 .454 L 1 .420 C .979 .431 .968 .439 .955 .430 C .944 .411 .932 .389 .918 .374 C .927 .346 .943 .313 .965 .274 C .978 .251 .991 .235 1 .221 L 1 .000 Z',
  // Central windswept spirit and black wings. Broad curved drapery is middle depth.
  'M .075 .000 L .651 .000 C .664 .026 .67 .047 .689 .069 C .710 .103 .700 .150 .690 .188 C .676 .239 .683 .277 .676 .310 C .683 .354 .694 .386 .699 .423 C .679 .448 .649 .468 .628 .496 C .611 .526 .589 .560 .573 .558 C .548 .551 .535 .524 .508 .502 C .491 .493 .477 .471 .476 .444 C .468 .402 .478 .350 .471 .318 C .454 .302 .448 .275 .446 .255 C .433 .235 .420 .213 .401 .203 C .384 .190 .374 .168 .360 .181 C .351 .197 .344 .191 .350 .166 C .358 .150 .364 .126 .376 .106 C .388 .089 .394 .065 .411 .051 C .422 .048 .416 .063 .405 .078 C .433 .064 .448 .064 .461 .087 C .477 .068 .487 .045 .502 .033 C .395 .025 .314 .052 .294 .070 C .212 .032 .121 .028 .075 .015 Z',
  // Jagged black rocks and real foam close to the lens; tablet sits on this ledge.
  'M .455 .635 C .478 .610 .491 .590 .508 .603 L .529 .589 L .545 .605 L .558 .592 L .573 .620 L .591 .600 L .608 .612 L .623 .596 C .646 .600 .674 .628 .704 .661 L .724 .692 C .716 .722 .695 .735 .694 .759 C .710 .796 .723 .819 .730 .853 L .749 .902 L .763 1 L .447 1 C .447 .949 .45 .920 .457 .889 C .451 .849 .438 .823 .444 .783 C .446 .749 .451 .706 .455 .635 Z'
];
function makeMasks(){
  const W=1536,H=Math.round(W/HERO_ASPECT),ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});ctx.canvas.width=W;ctx.canvas.height=H;
  const data=new Uint8Array(W*H*4);
  // Firefox throws SecurityError on getImageData if this canvas were tainted
  // (it is not: we only fill Path2D shapes). Guard anyway: on any readback
  // failure fall back to a flat depth field so the renderer can still start.
  try {
    outlines.forEach((path,ch)=>{
      ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,W,H);ctx.setTransform(W,0,0,H,0,0);ctx.fillStyle='#fff';ctx.fill(new Path2D(path));
      const a=ctx.getImageData(0,0,W,H).data;
      for(let i=0;i<W*H;i++)data[i*4+ch]=a[i*4+3];
    });
  } catch (e) {
    // Flat fallback: all mask weights zero -> uniform depth.
    data.fill(0);
  }
  return {data,w:W,h:H};
}
function makePigment(){
  const w=256,h=256,data=new Uint8Array(w*h*4);
  let seed=61571;const rnd=()=>{seed=(1664525*seed+1013904223)>>>0;return seed/4294967296};
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){let k=(y*w+x)*4;
    const a=.5+.23*Math.sin(x*.067+.6*Math.cos(y*.08))+.12*Math.sin(x*.151+y*.027)+.07*Math.sin(x*.30+y*.11);
    const b=.5+.18*Math.sin(x*.63+y*.18)+.10*Math.cos(y*.53-x*.18)+.16*(rnd()-.5);
    data[k]=cl(a)*255;data[k+1]=cl(b)*255;data[k+2]=rnd()*255;data[k+3]=255;
  }return {data,w,h};
}
function mesh(bounds,z,relief=0,nx=30,ny=28){
  const v=[],idx=[];
  for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){
    const u=lerp(bounds[0],bounds[2],i/nx),y=lerp(bounds[1],bounds[3],j/ny);
    // Gentle fixed relief does not pull or morph a face; all vertices of a
    // figure share its depth, with modest sculptural curvature only.
    const bump=relief*Math.sin(Math.PI*i/nx)*Math.sin(Math.PI*j/ny);
    v.push(u,y,z+bump,0,0,0,0);
  }
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){let a=j*(nx+1)+i,b=a+nx+1;idx.push(a,b,a+1,a+1,b,b+1)}
  return bufferPair(new Float32Array(v),new Uint16Array(idx));
}
// The vector regions are now landmarks for a continuous smooth depth field,
// not alpha-separated cutouts. No torn silhouette reveals a different painting.
function masksAt(u,v){
  const {data,w,h}=maskData,weights=[0,0,0,0];
  const offsets=[[-2,-2,.5],[-1,-2,1],[0,-2,1.5],[1,-2,1],[2,-2,.5],[-2,-1,1],[-1,-1,2],[0,-1,3],[1,-1,2],[2,-1,1],[-2,0,1.5],[-1,0,3],[0,0,4],[1,0,3],[2,0,1.5],[-2,1,1],[-1,1,2],[0,1,3],[1,1,2],[2,1,1],[-2,2,.5],[-1,2,1],[0,2,1.5],[1,2,1],[2,2,.5]];
  let weight=0;
  for(const [dx,dy,k] of offsets){
    const x=Math.round(cl(u+dx*.013)* (w-1)),y=Math.round(cl(v+dy*.016)*(h-1)),i=(y*w+x)*4;
    for(let c=0;c<4;c++)weights[c]+=data[i+c]*k/255;
    weight+=k;
  }return weights.map(a=>a/weight);
}
function depthAt(u,v){
  const [L,R,M,K]=masksAt(u,v);
  let z=lerp(depths.far,depths.mid,M);
  z=lerp(z,depths.left,L);z=lerp(z,depths.right,R);z=lerp(z,depths.rock,K);
  return {z,fig:Math.max(L,R,M,K),near:Math.max(L,R,K)};
}
function ellipseWeight(u,v,cx,cy,rx,ry){
 const dx=(u-cx)/rx,dy=(v-cy)/ry;
 return ease(cl(1-(dx*dx+dy*dy)));
}
function reliefMesh(nx=160,ny=116){
  const verts=[],indices=[];
  for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){
    const u=i/nx,v=j/ny,d=depthAt(u,v);
    const clear=1-ease(cl(d.fig*1.46));
    // Distinct atmospheric and running-water corridors, carefully clear of
    // faces/hands even when texture advection reaches its maximum amplitude.
    const sky=Math.max(ellipseWeight(u,v,.10,.135,.14,.13),ellipseWeight(u,v,.392,.268,.125,.104)*(1-ease(cl((v-.300)/.036))));
    const leftFall=ellipseWeight(u,v,.055,.535,.085,.34);
    const foamLeft=ellipseWeight(u,v,.235,.855,.24,.145);
    const ravine=ellipseWeight(u,v,.412,.817,.100,.163);
    const runoff=ellipseWeight(u,v,.935,.820,.132,.18);
    const cloud=clear*sky,sea=clear*Math.max(leftFall*.70,foamLeft,ravine,runoff);
    // Three cloth-tip patches; face/arm/gold lightning regions excluded by
    // construction, not altered in texture space.
    const hemLeft=ellipseWeight(u,v,.092,.447,.072,.123);
    const hemTeal=ellipseWeight(u,v,.532,.445,.068,.083)*(1-ellipseWeight(u,v,.623,.508,.056,.064));
    const hemCoral=ellipseWeight(u,v,.906,.649,.060,.078);
    verts.push(u,v,d.z,cloud,sea,hemLeft,Math.max(hemTeal,hemCoral));
  }
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){const a=j*(nx+1)+i,b=a+nx+1;indices.push(a,b,a+1,a+1,b,b+1);}
  return bufferPair(new Float32Array(verts),new Uint16Array(indices));
}
function mistMesh(bounds,z,kind,nx=34,ny=22){
 const verts=[],indices=[];
 for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){
   const u=lerp(bounds[0],bounds[2],i/nx),v=lerp(bounds[1],bounds[3],j/ny),d=depthAt(u,v),m=masksAt(u,v);
   // Hardware depth gives real occlusion; this smooth guard fades pigment
   // before crossing the continuous depth contour so no hard rim appears.
   let guard=1-ease(cl((d.z-(z-.21))/.20));
   if(kind===1){const fabric=ease(cl((v-.305)/.052))*ease(cl((u-.299)/.035))*ease(cl((.49-u)/.035));guard*=1-.93*fabric;}
   if(kind===3)guard*=(1-ease(cl(Math.max(m[0],m[1],m[2])*1.7)))*(1-ellipseWeight(u,v,.568,.751,.085,.070));
   verts.push(u,v,z,guard,0,0,0);
 }
 for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){const a=j*(nx+1)+i,b=a+nx+1;indices.push(a,b,a+1,a+1,b,b+1);}
 return bufferPair(new Float32Array(verts),new Uint16Array(indices));
}
function stormAt(state){
 const t=state.reduced?0:((state.time%24)+24)%24;
 const span=(start,end,from,to)=>{
   const q=cl((t-start)/(end-start));
   return {q,center:lerp(from,to,ease(q)),strength:Math.pow(Math.sin(Math.PI*q),2)};
 };
 const luna=span(0,10.7,-.080,.267),middle=span(2.8,14.3,.178,.728);
 const sea=span(6.5,22.1,1.115,-.112),curl=span(11.1,21.2,.51,.31);
 const leftCloth=span(4.2,14.1,0,1).strength,tealCloth=span(8.1,18.2,0,1).strength,coralCloth=span(11.7,20.6,0,1).strength;
 const light=span(8.7,16.0,0,1).strength,reflection=span(10.8,14.9,0,1).strength,foamLight=Math.max(span(8.5,14.5,0,1).strength,span(14,21.1,0,1).strength*.9);
 let phase=((t*6/24)%1+1)%1,p1=(phase+.5)%1,blend=Math.abs(2*phase-1);
 const waterfall=Math.max(span(3.5,15.5,0,1).strength,span(15.5,22,0,1).strength*.82);
 return{
   weather:[middle.center,middle.strength,sea.center,sea.strength],
   cloth:[leftCloth,tealCloth,coralCloth,0],
   optics:[phase,p1,blend,light],
   accents:[reflection,foamLight,waterfall,0],
   mist:[
    {type:0,bank:[luna.center,.081+.016*luna.q,.112,.047],str:luna.strength*.74,phase:luna.q,slant:.19},
    {type:1,bank:[middle.center,.275+.058*middle.q,.167,.057],str:middle.strength*.50,phase:middle.q,slant:.23},
    {type:2,bank:[sea.center,.800-.021*sea.strength,.184,.063],str:sea.strength*.62,phase:sea.q,slant:-.12},
    {type:3,bank:[curl.center,.806-.027*curl.strength,.120,.058],str:curl.strength*.54,phase:curl.q,slant:-.24}
   ]
 };
}
function bufferPair(v,i){const vb=allocate("Buffer"),ib=allocate("Buffer");gl.bindBuffer(gl.ARRAY_BUFFER,vb);gl.bufferData(gl.ARRAY_BUFFER,v,gl.STATIC_DRAW);gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ib);gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,i,gl.STATIC_DRAW);return {vb,ib,count:i.length};}
const depths={far:-.19,mid:.33,left:.94,right:1.03,rock:1.17,back:-1.05};
function setupMesh(){
  layers={
    hero:reliefMesh(),
    mistMoon:mistMesh([0,0,.34,.235],.115,0),
    mistMiddle:mistMesh([.08,.17,.85,.47],.225,1),
    mistSea:mistMesh([0,.70,1,1],.82,2),
    mistCurl:mistMesh([.18,.71,.63,1],1.245,3),
    back:mesh([0,0,1,1],depths.back,0,12,10),
    scholar:mesh([0,0,1,1],.12,.13,48,38),
    gallery:mesh([0,0,1,1],-.19,.0,18,14)
  };
}
function roundedRect(w,h,r,n=8){let p=[];const centers=[[w/2-r,h/2-r],[-w/2+r,h/2-r],[-w/2+r,-h/2+r],[w/2-r,-h/2+r]];for(let c=0;c<4;c++)for(let i=0;i<n;i++){let a=(c*Math.PI/2)+i/(n-1)*Math.PI/2;p.push([centers[c][0]+r*Math.cos(a),centers[c][1]+r*Math.sin(a)]);}return p;}
function box(w,h,d,b=.009){
  let out=[],ind=[];let ring=[roundedRect(w-2*b,h-2*b,Math.max(b,.018)),roundedRect(w,h,.025),roundedRect(w,h,.025),roundedRect(w-2*b,h-2*b,Math.max(b,.018))];
  let z=[d/2,d/2-b,-d/2+b,-d/2],N=ring[0].length;
  function tri(a,b,c){let normal=norm(cross(sub(b,a),sub(c,a)));let k=out.length/6;for(let p of [a,b,c])out.push(...p,...normal);ind.push(k,k+1,k+2);}
  function pt(j,i){let a=ring[j][(i+N)%N];return [a[0],a[1],z[j]];}
  for(let i=0;i<N;i++){tri([0,0,z[0]],pt(0,i),pt(0,i+1));tri([0,0,z[3]],pt(3,i+1),pt(3,i));}
  for(let j=0;j<3;j++)for(let i=0;i<N;i++){tri(pt(j,i),pt(j+1,i),pt(j,i+1));tri(pt(j,i+1),pt(j+1,i),pt(j+1,i+1));}
  return bufferPair(new Float32Array(out),new Uint16Array(ind));
}
function frameOf(scene){
  const aspect=canvas.width/canvas.height,asset=scene==='hero'?textures.hero:scene==='scholar'?textures.scholar:textures.back;
  const a=asset.aspect,cover=Math.max(1,aspect/a)*(scene==='hero'?1.060:1.075);
  const cx=scene==='hero'?(aspect<.85?.43:.50):scene==='scholar'?(aspect<.85?.49:.50):.5;
  const cy=scene==='hero'?.420:scene==='scholar'?.50:.50;
  return [2*TAN*cover*a,2*TAN*cover,cx,cy];
}
function worldAt(u,v,z,fr){return [(u-fr[2])*fr[0]*(C-z),(fr[3]-v)*fr[1]*(C-z),z];}
function bindTex(p,name,t,unit){gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,t);gl.uniform1i(p.u[name],unit);}
function paint(layer,tex,region,fr,vp,reveal,tint=[1,1,1],shadow=[0,0,1,0],storm=null){
  const p=program;gl.useProgram(p.p);gl.bindBuffer(gl.ARRAY_BUFFER,layer.vb);gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,layer.ib);
  gl.enableVertexAttribArray(p.a.uvz);gl.vertexAttribPointer(p.a.uvz,3,gl.FLOAT,false,28,0);
  gl.enableVertexAttribArray(p.a.flow);gl.vertexAttribPointer(p.a.flow,4,gl.FLOAT,false,28,12);
  gl.uniformMatrix4fv(p.u.vp,false,vp);gl.uniform4f(p.u.framing,...fr);gl.uniform1f(p.u.region,region);
  const zero=[0,0,0,0];gl.uniform4f(p.u.weather,...(storm?.weather||zero));gl.uniform4f(p.u.cloth,...(storm?.cloth||zero));gl.uniform4f(p.u.optics,...(storm?.optics||zero));gl.uniform4f(p.u.accents,...(storm?.accents||zero));gl.uniform3f(p.u.tint,...tint);gl.uniform4f(p.u.shadow,...shadow);gl.uniform2f(p.u.resolution,canvas.width,canvas.height);gl.uniform1f(p.u.reveal,reveal);
  bindTex(p,'imageTex',tex,0);bindTex(p,'regions',maskTex,1);bindTex(p,'pigment',noiseTex,2);
  gl.drawElements(gl.TRIANGLES,layer.count,gl.UNSIGNED_SHORT,0);
}
function paintMist(layer,fr,vp,reveal,event){
 if(event.str<.003)return;
 const p=mistProgram;gl.useProgram(p.p);gl.bindBuffer(gl.ARRAY_BUFFER,layer.vb);gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,layer.ib);
 gl.enableVertexAttribArray(p.a.uvz);gl.vertexAttribPointer(p.a.uvz,3,gl.FLOAT,false,28,0);
 gl.enableVertexAttribArray(p.a.flow);gl.vertexAttribPointer(p.a.flow,4,gl.FLOAT,false,28,12);
 gl.uniformMatrix4fv(p.u.vp,false,vp);gl.uniform4f(p.u.framing,...fr);
 gl.uniform4f(p.u.bank,...event.bank);gl.uniform4f(p.u.mistParams,event.type,event.str,event.phase,event.slant);
 gl.uniform2f(p.u.resolution,canvas.width,canvas.height);gl.uniform1f(p.u.reveal,reveal);
 bindTex(p,'imageTex',textures.hero.t,0);bindTex(p,'pigment',noiseTex,2);
 gl.depthMask(false);gl.drawElements(gl.TRIANGLES,layer.count,gl.UNSIGNED_SHORT,0);gl.depthMask(true);
}
function object(mesh,model,vp,eye,reveal,color,rough=.35,material=0){
  const p=objectProgram;gl.useProgram(p.p);gl.bindBuffer(gl.ARRAY_BUFFER,mesh.vb);gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,mesh.ib);
  gl.enableVertexAttribArray(p.a.vertex);gl.vertexAttribPointer(p.a.vertex,3,gl.FLOAT,false,24,0);
  gl.enableVertexAttribArray(p.a.normal);gl.vertexAttribPointer(p.a.normal,3,gl.FLOAT,false,24,12);
  gl.uniformMatrix4fv(p.u.vp,false,vp);gl.uniformMatrix4fv(p.u.model,false,model);gl.uniform3f(p.u.eye,...eye);gl.uniform3f(p.u.color,...color);
  gl.uniform1f(p.u.rough,rough);gl.uniform1f(p.u.material,material);gl.uniform2f(p.u.resolution,canvas.width,canvas.height);gl.uniform1f(p.u.reveal,reveal);bindTex(p,'pigment',noiseTex,2);
  gl.drawElements(gl.TRIANGLES,mesh.count,gl.UNSIGNED_SHORT,0);
}
function renderDevice(fr,vp,eye,reveal,scene){
  if(scene==='hero'){
    // A small lacquered field slate leans into the rock, not out towards
    // the viewer. The contact point carries the same relief depth.
    const u=.568,v=.751,z=depthAt(u,v).z+.067;
    let p=worldAt(u,v,z,fr),model=multiply(translation(...p),multiply(rotateY(.26),multiply(rotateX(-.63),rotateZ(-.32))));
    model=multiply(model,translation(0,.142,0));
    object(deviceMesh.shell,model,vp,eye,reveal,[.64,.055,.27],.27);
    object(deviceMesh.inset,multiply(model,translation(0,.012,.023)),vp,eye,reveal,[.27,.035,.105],.31);
    object(deviceMesh.badge,multiply(model,translation(0,-.11,.027)),vp,eye,reveal,[.80,.38,.48],.21,1);
    object(deviceMesh.rule,multiply(model,translation(0,.084,.028)),vp,eye,reveal,[.90,.52,.62],.24,1);
  }else{
    // A distinct, thin graphite/brass drafting tool placed on the parchment.
    const p=worldAt(.346,.663,.29,fr);
    let model=multiply(translation(...p),multiply(rotateY(-.14),rotateZ(-.34)));
    object(deviceMesh.stylus,model,vp,eye,reveal,[.12,.15,.15],.25,1);
    object(deviceMesh.tip,multiply(model,translation(.116,0,0)),vp,eye,reveal,[.75,.53,.24],.29,1);
  }
}
function sceneMatrices(state,scene,entrance=0){
  const f=frameOf(scene);
  const moving=state.reduced?0:1,aspect=canvas.width/canvas.height;
  // Anchored perspective view, controlled 0–3.4 degree orbit. Tiny far vs
  // visibly nearer landmark changes derive from actual depth, not CSS offsets.
  const phase=((state.time%24)+24)%24*(2*Math.PI/24);
  const ax=state.forceCamera?state.x:state.x*.86+Math.sin(phase)*.10;
  const ay=state.forceCamera?state.y:state.y*.82+Math.sin(phase+.7)*.08;
  const x=.23*cl(ax,-1,1)*moving,y=.12*cl(ay,-1,1)*moving;
  const push=(state.dolly||0)*.24*moving;
  const eye=[x+(scene==='scholar'?.08*entrance:0),y,C-push+(scene==='scholar'?.20*entrance:0)];
  const projection=perspective(aspect);
  const anchor=C-depths.far;
  projection[8]=-eye[0]/(TAN*aspect*anchor);projection[9]=-eye[1]/(TAN*anchor);
  const vp=multiply(projection,lookAt(eye,[eye[0],eye[1],0]));return{fr:f,vp,eye};
}
function drawScene(scene,state,reveal=-1,entrance=0){
  let {fr,vp,eye}=sceneMatrices(state,scene,entrance),im;
  if(scene==='hero'){
    const backfr=frameOf('back');
    paint(layers.back,textures.back.t,-1,backfr,vp,reveal,[.86,.84,.80]);
    const storm=stormAt(state);
    paint(layers.hero,textures.hero.t,-1,fr,vp,reveal,[1,1,1],[.568,.754,.043,.52],storm);
    [layers.mistMoon,layers.mistMiddle,layers.mistSea,layers.mistCurl].forEach((layer,i)=>paintMist(layer,fr,vp,reveal,storm.mist[i]));
    renderDevice(fr,vp,eye,reveal,'hero');
  }else if(scene==='scholar'){
    paint(layers.scholar,textures.scholar.t,-1,fr,vp,reveal,[.94,.95,.94],[.346,.665,.041,.25]);
    renderDevice(fr,vp,eye,reveal,'scholar');
  }else{
    paint(layers.gallery,textures.back.t,-1,fr,vp,reveal,[.46,.53,.49]);
  }
  return {fr,vp,eye};
}
const names=['hero','scholar','gallery'];
function size(){
  const dpr=window.devicePixelRatio||1,rect=canvas.getBoundingClientRect();
  // This is a decorative background. Bound fill cost even on high-DPI displays.
  const dw=Math.max(1,Math.round(rect.width*dpr)),dh=Math.max(1,Math.round(rect.height*dpr));
  const scale=Math.min(1,2048/Math.max(dw,dh),Math.sqrt((1600*900)/(dw*dh)));
  const w=Math.max(1,Math.floor(dw*scale)),h=Math.max(1,Math.floor(dh*scale));
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;return true;}return false;
}
function render(state,verify=false){
  lastState={...lastState,...state};if(!ready)return false;
  if(gl.isContextLost()){fallback('WebGL context lost');return false;}
  // A cleared or incomplete GPU frame must reveal the approved backing,
  // never an opaque fill covering the painting.
  const resized=size();gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.disable(gl.CULL_FACE);gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
  const c=cl(Math.floor(lastState.chapter),0,2),p=cl(lastState.progress||0);
  if(lastState.reduced||p>=.999){lastMatrices=drawScene(names[p>=.999&&c<2?c+1:c],lastState);}
  else {
    lastMatrices=drawScene(names[c],lastState);
    if(p>.001&&c<2){gl.clear(gl.DEPTH_BUFFER_BIT);drawScene(names[c+1],lastState,p,1-p);}
  }
  // getError is bounded to a 250ms cadence plus first/resized/resumed
  // frames; no synchronous pixel readback or continuous GPU polling.
  const now=performance.now();
  if(verify||resized||now-lastHealth>=250){
    lastHealth=now;
    const code=gl.getError();
    if(code!==gl.NO_ERROR){fallback('WebGL frame error '+code);return false;}
  }
  return true;
}
async function setup(){
  const job=++generation;
  gl=canvas.getContext('webgl',{alpha:true,antialias:false,depth:true,stencil:false,preserveDrawingBuffer:false,powerPreference:'low-power',failIfMajorPerformanceCaveat:true});
  if(!gl)throw Error('WebGL unavailable');
  const images=ART;
  if(!images)throw Error('Local art data not loaded');
  // The Arena backdrop only renders chapter zero. Decode its two textures
  // asynchronously and give the browser a turn between uploads.
  for(const k of ['hero','back']){
    const image=await loadImage(images[k]);
    await image.decode?.();
    if(dead || job!==generation)return;
    textures[k]={t:newTexture(image),width:image.naturalWidth,height:image.naturalHeight,aspect:image.naturalWidth/image.naturalHeight};
    await new Promise(resolve=>w.setTimeout(resolve,0));
    if(dead || job!==generation)return;
  }
  maskData=makeMasks();maskTex=newTexture({data:new Uint8Array([0,0,0,0]),w:1,h:1},1);noiseTex=newTexture(makePigment(),2);
  program=createProgram(VERT,FRAG,['uvz','flow'],['vp','framing','weather','cloth','optics','accents','imageTex','regions','region','tint','shadow','pigment','resolution','reveal']);
  mistProgram=createProgram(MIST_VERT,MIST_FRAG,['uvz','flow'],['vp','framing','bank','mistParams','imageTex','pigment','resolution','reveal']);
  objectProgram=createProgram(OBJECT_VERT,OBJECT_FRAG,['vertex','normal'],['vp','model','color','eye','rough','material','pigment','resolution','reveal']);
  setupMesh();
  deviceMesh={shell:box(.258,.292,.042,.011),inset:box(.215,.205,.008,.004),badge:box(.055,.012,.004,.0015),rule:box(.149,.011,.004,.001),stylus:box(.215,.017,.018,.004),tip:box(.025,.010,.010,.002)};
  ready=true;error='';lastHealth=-Infinity;onChange('webgl');
}

function fallback(e){
  if(dead)return;
  error=String(e);release(false);onChange('static');
}
function start(){
  if(dead||ready||loading)return;
  loading=true;const expected=generation+1;
  setup().then(()=>{if(generation===expected)loading=false},e=>{if(!dead&&generation===expected){loading=false;fallback(e)}});
}
function lost(e){e.preventDefault();fallback('WebGL context lost')}
function restored(){if(!dead)onChange('restored')}
canvas.addEventListener('webglcontextlost',lost);canvas.addEventListener('webglcontextrestored',restored);
return {
  get ready(){return ready},start,
  render(state,verify){try{return render(state,verify)}catch(e){fallback(e);return false;}},
  dispose(){if(dead)return;dead=true;canvas.removeEventListener('webglcontextlost',lost);canvas.removeEventListener('webglcontextrestored',restored);release(true);}
};
}
const IDLE_ART={"still":api.runtime.getURL('appearance/art/still.webp'),"motion":api.runtime.getURL('appearance/art/motion.avif')};
function backdrop(initial, main, sceneLease) {
    // Decorative ownership is independent from transient control roles.
    const ownedScene=[];
    const sceneNodes=[[main,'main']];
    if(sceneLease?.kind==='leaderboard')sceneNodes.push([sceneLease.chain[0],'leaderboard-layout']);
    for(const [node,value] of sceneNodes){
        if(node&&!node.hasAttribute('data-obstudio-scene')){node.setAttribute('data-obstudio-scene',value);ownedScene.push([node,value]);}
    }
    const layer=document.createElement('div');
    const canvas=initial.interactive ? document.createElement('canvas') : null;
    layer.className='obstudio-layer';layer.setAttribute('aria-hidden','true');layer.setAttribute('data-obstudio-owned-layer','storm');
    layer.setAttribute('data-obstudio-renderer','static');
    Object.assign(layer.style,{position:'fixed',pointerEvents:'none',overflow:'hidden',backgroundColor:'#111719',
      backgroundImage:'url("'+IDLE_ART.still+'")',backgroundSize:'cover',backgroundPosition:'center',backgroundRepeat:'no-repeat'});
    if(canvas){
        canvas.setAttribute('aria-hidden','true');Object.assign(canvas.style,{display:'block',width:'100%',height:'100%',pointerEvents:'none',visibility:'hidden'});
        layer.appendChild(canvas);
    }
    main.prepend(layer);
    const listeners=[];
    function listen(target,type,fn,settings){
        if(!target)return;
        if(typeof target.addEventListener==='function'){
            target.addEventListener(type,fn,settings);listeners.push(()=>target.removeEventListener(type,fn,settings));
        }else if(type==='change'&&target.addListener){
            target.addListener(fn);listeners.push(()=>target.removeListener(fn));
        }
    }
    const reduced=w.matchMedia?.('(prefers-reduced-motion: reduce)'),forced=w.matchMedia?.('(forced-colors: active)');
    const editor='textarea,input,[contenteditable="true"],[contenteditable="plaintext-only"],[data-obstudio-role="editor"]';
    let options=initial,gpu=null,elapsed=0,raf=null,last=null,x=0,y=0,tx=0,ty=0,vx=0,vy=0,dead=false,rect=null,lastKey='',started=false;
    let delay=null,idle=null,warmed=false,failed=false;
    function editing(){return Boolean(document.activeElement?.closest?.(editor))}
    function modalOpen(){return Boolean(document.querySelector('dialog[open], [role="dialog"][data-state="open"]:not([hidden])'))}
    let lastModal=modalOpen();
    function stop(){
        if(raf!==null)w.cancelAnimationFrame(raf);
        raf=last=null;vx=vy=0;tx=x;ty=y;
    }
    function canAnimate(){return !dead&&!document.hidden&&!forced?.matches&&!options.quiet&&!reduced?.matches&&!lastModal}
    function moving(){return gpu?.ready&&canAnimate()}
    function geometry(){
        if(dead||!main.isConnected)return false;
        const b=main.getBoundingClientRect(),dpr=w.devicePixelRatio||1;
        if(!(b.width>0&&b.height>0))return false;
        const next=[b.left,b.top,b.width,b.height,dpr];
        if(rect&&next.every((n,i)=>n===rect[i]))return false;
        rect=next;Object.assign(layer.style,{left:b.left+'px',top:b.top+'px',width:b.width+'px',height:b.height+'px'});
        return true;
    }
    function canvasVisible(show){
        if(!canvas)return;
        const state=show?'webgl':'static',visibility=show?'visible':'hidden';
        if(layer.getAttribute('data-obstudio-renderer')!==state)layer.setAttribute('data-obstudio-renderer',state);
        if(canvas.style.visibility!==visibility)canvas.style.visibility=visibility;
    }
    function cancelWarmup(){
        if(delay!==null)w.clearTimeout(delay);
        if(idle!==null)w.cancelIdleCallback?.(idle);
        delay=idle=null;
    }
    function warmup(){
        idle=null;
        if(!main.isConnected||!layer.isConnected||!canAnimate())return;
        warmed=true;
        sync();
    }
    function scheduleMotion(){
        if(!canAnimate()){cancelWarmup();return;}
        // Non-interactive mode is the default: keep the single still frame.
        // Decoding the 576-frame AVIF after idle stalls Arena on first load.
        if(!canvas)return;
        if(warmed||delay!==null||idle!==null||document.readyState!=='complete')return;
        // Let Arena hydrate with just the still. Never decode the animated
        // fallback alongside the interactive textures during GPU startup.
        delay=w.setTimeout(()=>{
            delay=null;
            if(!canAnimate())return;
            if(w.requestIdleCallback)idle=w.requestIdleCallback(warmup);
            else warmup();
        },1200);
    }
    function paint(){
        if(!rect||!moving())return;
        const state={time:elapsed,x,y,chapter:0,progress:0,dolly:0,reduced:false,forceCamera:false};
        const k=[elapsed,x,y,rect[2],rect[3],rect[4]].join('/');
        if(k===lastKey)return;
        // First and resumed poses are verified before the opaque artwork is exposed.
        if(gpu.render(state,lastKey==='')){lastKey=k;canvasVisible(true);}
    }
    function frame(now){
        raf=null;
        if(!moving())return;
        if(last!==null&&now-last<33){raf=w.requestAnimationFrame(frame);return;}
        const dt=last===null?0:Math.min(.10,Math.max(0,(now-last)/1000));
        last=now; elapsed+=dt;
        // Critically damped spring: bounded perspective response, no overshoot.
        const k=4.4,damping=Math.exp(-k*dt),dx=x-tx,dy=y-ty,ix=(vx+k*dx)*dt,iy=(vy+k*dy)*dt;
        x=tx+(dx+ix)*damping;y=ty+(dy+iy)*damping;
        vx=(vx-k*ix)*damping;vy=(vy-k*iy)*damping;
        if(Math.abs(x)>1){x=Math.sign(x);vx=0;}
        if(Math.abs(y)>1){y=Math.sign(y);vy=0;}
        paint();
        if(moving())raf=w.requestAnimationFrame(frame);
    }
    function sync(){
        stop();if(dead)return;
        layer.style.visibility=forced?.matches?'hidden':'';
        // One owner, including renderer failure: no native-main CSS image path.
        // The animated backing is used only while the enhanced renderer is absent.
        lastModal=modalOpen();
        scheduleMotion();
        const still=!canvas||!warmed||!canAnimate()||!failed;
        const motionSupported=w.CSS?.supports?.('background-image','image-set(url("") type("image/avif"))');
        const stillImage='url("'+IDLE_ART.still+'")';
        const image=still||!motionSupported?stillImage:'url("'+IDLE_ART.motion+'"), '+stillImage;
        if(layer.style.backgroundImage!==image)layer.style.backgroundImage=image;
        geometry();
        if(!canAnimate()){lastKey='';canvasVisible(false);return;}
        if(warmed&&canvas&&!started){
            started=true;
            if(!gpu)gpu=stormRenderer(canvas,onRenderer);
            gpu.start();
        }
        paint();if(moving()&&raf===null)raf=w.requestAnimationFrame(frame);
    }
    function onRenderer(state){
        if(dead)return;
        lastKey='';canvasVisible(false);
        failed=state==='static';
        if(state==='restored')started=false;
        // A successful setup is not yet a successful frame.
        sync();
    }
    function resume(){if(dead)return;lastKey='';canvasVisible(false);sync()}
    function syncGeometry(){if(geometry())paint()}
    listen(w,'load',sync,{once:true});
    listen(w,'resize',sync);listen(w,'scroll',syncGeometry,{passive:true,capture:true});
    listen(w.visualViewport,'resize',syncGeometry,{passive:true});listen(w.visualViewport,'scroll',syncGeometry,{passive:true});
    listen(document,'visibilitychange',resume);listen(document,'resume',resume);listen(w,'pageshow',resume);listen(reduced,'change',sync);listen(forced,'change',sync);
    if(canvas)listen(w,'pointermove',e=>{
        if(!moving()||editing()||!rect||e.pointerType==='touch')return;
        tx=Math.max(-1,Math.min(1,2*(e.clientX-rect[0])/Math.max(1,rect[2])-1));
        ty=Math.max(-1,Math.min(1,1-2*(e.clientY-rect[1])/Math.max(1,rect[3])));
    },{passive:true});
    listen(w,'blur',()=>{tx=ty=0;});
    sync();
    return{
      main,layer,
      ownsMarker(node){return ownedScene.some(([owned,value])=>node===owned&&node.getAttribute('data-obstudio-scene')===value)},
      get attached(){return layer.isConnected&&layer.parentElement===main&&layer.matches('.obstudio-layer[data-obstudio-owned-layer="storm"]')&&ownedScene.every(([node,value])=>node.getAttribute('data-obstudio-scene')===value)},
      syncGeometry,
      update(next){const nextModal=modalOpen();if(options.quiet===next.quiet&&lastModal===nextModal)return;options=next;lastModal=nextModal;sync();},
      remove(){if(dead)return;dead=true;stop();cancelWarmup();listeners.splice(0).forEach(remove=>remove());gpu?.dispose();gpu=null;layer.remove();for(const [node,value] of ownedScene)if(node.getAttribute('data-obstudio-scene')===value)node.removeAttribute('data-obstudio-scene');}
    };
}
const root=document.documentElement;
const attrs=['data-obstudio-appearance','data-obstudio-accent','data-obstudio-surface','data-obstudio-quiet'];
function normalize(raw){return{theme:raw?.theme==='default'?'default':'obsidian',accent:'iris',surface:'smoke',quiet:raw?.quiet===true,interactive:raw?.interactive===true}}
let restore=null,owned=null,scene=null,revision=0,opts=null,tree=null,path=null,blockedMain=null,watchedMain=null,roleDims=null,roleStyle=null,lease=null,blockedAnchor=null,routePoll=null,lastLease=null;
const mainSelector='main.bg-background';
// Storm Folio is the primary theme when selected: the artwork attaches to
// the page's single visible main even when the dated matcher cannot
// recognise the landing structure. Lease-verified paths still win below.
const leaderboardPath='/leaderboard';
const leaderboardMain='main#root-portal-target.h-full.min-h-0';
const leaderboardShell='div.flex.min-h-0.flex-1.flex-col.overflow-y-hidden';
const leaderboardLayout='div.bg-background.relative.flex.h-full.flex-1.flex-col.overflow-hidden';
const leaderboardScroll='div.min-h-0.w-full.flex-1.overflow-auto';
const leaderboardContainer='div[class~="@container"]';
const leaderboardContent='div.mx-auto.w-full[class~="max-w-[1400px]"].px-4.pb-8[class~="sm:px-6"][class~="lg:px-8"]';
const leaderboardHeader='header.border-border-faint.bg-surface-primary.flex.h-12.shrink-0.items-center.gap-2.border-b';
const leaderboardNav='nav[aria-label="Leaderboard pages"]';
const leaderboardTabs='[role="tablist"][aria-label="Performance by categories"]';
const sceneForced=w.matchMedia?.('(forced-colors: active)');
const sceneContrast=w.matchMedia?.('(prefers-contrast: no-preference)');
const shellSelector='div[class~="group/sidebar-wrapper"].flex.min-h-svh.w-full';
const wrapSelector='div.min-h-0.flex-1.overflow-hidden';
const columnSelector='div.relative.flex.h-full.flex-col';
const stackSelector='div.relative.flex.flex-1.flex-col.items-center.px-4[class~="md:justify-center"]';
const presentationSelector='div[role="presentation"].max-w-2xl.relative.flex.w-full.flex-col';
const composerBase='div.bg-surface-secondary.relative.w-full[class~="rounded-[14px]"].border';
const composerSelector=composerBase+'.border-border-faint:not(.border-border-medium),'+composerBase+'.border-border-medium:not(.border-border-faint)[class~="transition-[border-color,box-shadow]"]';
const editorPath=':scope > div.flex.w-full.flex-col.items-start.justify-center.p-2 > div.flex.w-full.flex-col.items-start.justify-center > div.flex.w-full.items-end.gap-2 > div.min-w-0.flex-1[class~="min-h-[32px]"] > div.editor-content[class~="max-h-[40vh]"][class~="min-h-[32px]"][class~="md:min-h-[32px]"],:scope > div.flex.w-full.flex-col.items-start.justify-center.p-2 > div.flex.w-full.flex-col.items-start.justify-center > div.flex.w-full.items-end.gap-2 > div.min-w-0.flex-1[class~="min-h-[32px]"][class~="md:min-h-[80px]"] > div.editor-content[class~="max-h-[40vh]"][class~="min-h-[32px]"][class~="md:min-h-[80px]"]';
const publicHero='div.flex.flex-col.pb-6[class~="min-h-[100cqh]"]';
const publicEditor=publicHero+' form.relative.w-full > div.bg-surface-secondary.border .editor-content > .tiptap[contenteditable="true"]';
const publicEditorial=publicHero+' + div.mx-auto.w-full.flex-col[class~="max-w-[992px]"] > section.bg-surface-secondary.rounded-3xl';
function removeScene(){scene?.remove();scene=null;lease=null}
function sceneConflict(){
    // Marker values alone do not identify this instance. Retain only the exact
    // layer and marker nodes this backdrop created; never adopt a foreign owner.
    for(const node of document.querySelectorAll('.obstudio-layer,[data-obstudio-owned-layer]'))if(node!==scene?.layer)return true;
    for(const node of document.querySelectorAll('[data-obstudio-scene]'))if(!scene?.ownsMarker(node))return true;
    return false;
}
function primaryMain(){
    // Storm Folio is the primary theme when selected: the artwork attaches to
    // the page's single visible main even when the dated matcher cannot
    // recognise the landing structure. Lease-verified paths still win below.
    if(!document.body)return null;
    const mains=[...document.querySelectorAll('main,[role="main"]')].filter(visibleSceneNode);
    return mains.length===1?mains[0]:null;
}
function candidateMain(){
    const selector=(w.location?.pathname||'')===leaderboardPath?mainSelector+','+leaderboardMain:mainSelector;
    const nodes=[...document.querySelectorAll(selector)];
    return nodes.length===1?nodes[0]:null;
}
function visibleSceneNode(node){
    if(!node?.isConnected||node.closest('[hidden],[aria-hidden="true"],[inert]'))return false;
    const rect=node.getBoundingClientRect(),style=w.getComputedStyle(node);
    return rect.width>0&&rect.height>0&&style.display!=='none'&&style.visibility!=='hidden'&&style.visibility!=='collapse';
}
function uniqueMain(main){
    if(!main||document.querySelectorAll('main,[role="main"]').length!==1)return null;
    return visibleSceneNode(main)?main:null;
}
function identityLease(value){
    if(!value||value.pathname!==(w.location?.pathname||'')||!value.main?.isConnected||document.querySelectorAll('main,[role="main"]').length!==1)return false;
    const {main,shell,chain,kind}=value;
    if(main.parentElement!==shell||!shell.isConnected)return false;
    if(kind==='leaderboard'){
        if(value.pathname!==leaderboardPath||!main.matches(leaderboardMain)||!shell.matches(leaderboardShell)||chain.length!==4)return false;
        if(!chain.every((node,i)=>node.matches([leaderboardLayout,leaderboardScroll,leaderboardContainer,leaderboardContent][i])))return false;
    }else if(!main.matches(mainSelector))return false;
    for(let i=0;i<chain.length;i++)if(!chain[i].isConnected||chain[i].parentElement!==(i?chain[i-1]:main))return false;
    return kind==='leaderboard'||(kind==='dated'?main.matches('main.bg-background.relative.min-h-svh.w-full.flex-1.overflow-x-auto')&&shell.matches(shellSelector)&&chain.length===3&&chain[0].matches(wrapSelector)&&chain[1].matches(columnSelector)&&chain[2].matches(stackSelector):
        kind==='public'&&chain.length>0&&chain[chain.length-1].matches('div.relative.isolate'));
}
function visibleLease(value){
    return [value.main,value.shell,...value.chain].every(visibleSceneNode);
}
function validLease(value){return identityLease(value)&&visibleLease(value)}

function acquireLease(main){
    if(!uniqueMain(main)||!main.parentElement)return null;
    const shell=main.parentElement,pathname=w.location?.pathname||'';
    // Never take over a marker owned by another script or unfinished instance.
    if(main.hasAttribute('data-obstudio-scene'))return null;
    if(pathname===leaderboardPath){
        if(!main.matches(leaderboardMain)||!shell.matches(leaderboardShell)||main.querySelector('.editor-content'))return null;
        const layouts=[...main.querySelectorAll(':scope > '+leaderboardLayout)];
        if(layouts.length!==1||layouts[0].hasAttribute('data-obstudio-scene'))return null;
        const layout=layouts[0],headers=layout.querySelectorAll(':scope > '+leaderboardHeader),contents=layout.querySelectorAll(':scope > '+leaderboardScroll+' > '+leaderboardContainer+' > '+leaderboardContent);
        if(headers.length!==1||headers[0].querySelectorAll(':scope > '+leaderboardNav).length!==1||contents.length!==1)return null;
        const content=contents[0],tabs=content.querySelectorAll(leaderboardTabs);
        if(tabs.length!==1||!tabs[0].querySelector(':scope > div.flex.w-max.items-center > button[role="tab"]'))return null;
        // The table can hydrate/remount independently. It is not a lease anchor.
        const container=content.parentElement,scroll=container.parentElement,value={main,shell,chain:[layout,scroll,container,content],kind:'leaderboard',pathname};
        return validLease(value)?value:null;
    }
    // Dated source-known landing core. Optional headline/chips are not part
    // of decorative identity; only the native role module may style controls.
    if(shell.matches(shellSelector)&&main.matches('main.bg-background.relative.min-h-svh.w-full.flex-1.overflow-x-auto')){
        const stacks=[...main.querySelectorAll(':scope > '+wrapSelector+' > '+columnSelector+' > '+stackSelector)].filter(visibleSceneNode);
        if(stacks.length===1){
            const stack=stacks[0],ps=[...stack.children].filter(e=>e.matches(presentationSelector)&&visibleSceneNode(e));
            if(ps.length===1){
                const present=ps[0],cards=[...present.querySelectorAll(composerSelector)].filter(visibleSceneNode);
                if(cards.length===1){
                    const card=cards[0],editors=[...card.querySelectorAll(editorPath)].filter(visibleSceneNode);
                    if(card.parentElement?.matches('div.order-2')&&card.parentElement.parentElement===present&&editors.length===1&&main.querySelectorAll('.editor-content').length===1){
                        const column=stack.parentElement,wrap=column.parentElement,value={main,shell,chain:[wrap,column,stack],kind:'dated',pathname};
                        if(validLease(value))return value;
                    }
                }
            }
        }
    }
    // Measured public-home shape, formerly the CSS fallback acquisition gate.
    // After acquisition only its stable isolate/ancestor identities persist.
    const isolates=[...main.querySelectorAll('div.relative.isolate')].filter(e=>visibleSceneNode(e)&&e.querySelectorAll(':scope > '+publicEditor).length===1&&e.querySelector(':scope > '+publicEditorial));
    if(isolates.length!==1||main.querySelectorAll('.editor-content').length!==1)return null;
    const chain=[];for(let n=isolates[0];n&&n!==main;n=n.parentElement){if(n.localName!=='div')return null;chain.unshift(n)}
    const value={main,shell,chain,kind:'public',pathname};return validLease(value)?value:null;
}
function watchMain(main){
    const nodes=lease?[root,lease.main,lease.shell,...lease.chain]:main?[root,main]:[root];
    if(lease)for(let n=lease.shell.parentElement;n&&n!==root;n=n.parentElement)nodes.push(n);
    const same=watchedMain&&watchedMain.length===nodes.length&&nodes.every((node,i)=>node===watchedMain[i]);
    if(same)return;
    roleDims?.disconnect();roleStyle?.disconnect();watchedMain=nodes;
    for(const node of nodes){roleDims?.observe(node);roleStyle?.observe(node,{attributes:true,attributeFilter:['class','style']});}
}
function reconcile(freshMains){
    if(!opts||opts.theme==='default'||!document.body){removeScene();watchMain(null);return}
    const policySuppressed=sceneForced?.matches||sceneContrast&&!sceneContrast.matches||!root.classList.contains('dark');
    const pathname=w.location?.pathname||'',candidate=candidateMain();
    if(sceneConflict()){removeScene();watchMain(candidate);return;}
    // Same reused main cannot carry a decorative lease to a different route.
    // A fresh native-marker transaction is required before reacquisition.
    if(path!==null&&pathname!==path){
        // On a leaderboard SPA transition the native subtree can commit before
        // the URL receipt. Retain its former anchor only for that route boundary;
        // a newly mounted candidate must not become its own permanent fence.
        const previous=lease||((path===leaderboardPath||pathname===leaderboardPath)?lastLease:null);
        blockedMain=previous?.main||scene?.main||(pathname===leaderboardPath?null:candidate);
        blockedAnchor=previous?.chain[previous.chain.length-1]||null;removeScene();
    }
    path=pathname;
    if(blockedMain){
        if(candidate&&candidate!==blockedMain||blockedAnchor&&!blockedMain.contains(blockedAnchor)||pathname===leaderboardPath&&lastLease?.kind==='leaderboard'&&identityLease(lastLease)||freshMains?.has?.(blockedMain)){blockedMain=null;blockedAnchor=null;}
    }
    if(lease&&!identityLease(lease))removeScene();
    if(!policySuppressed&&!lease&&candidate!==blockedMain){lease=acquireLease(candidate);if(lease)lastLease=lease;}
    const main=lease?.main??primaryMain();
    watchMain(main||candidate);
    if(!main||(main===blockedMain&&lease?.main===main)){removeScene();return}
    // Same verified native identity can temporarily be hidden/zero-sized/inert.
    // Dispose only decoration, retain no control styling, and keep its exact
    // ancestors observed. A visible return must revalidate the same chain;
    // optional editor/suggestion/editorial remounts are not new acquisition.
    if(policySuppressed||(lease&&!visibleLease(lease))){scene?.remove();scene=null;return;}
    if(scene&&(scene.main!==main||!scene.attached)){scene.remove();scene=null;}
    if(!scene)scene=backdrop(opts,main,lease);
    else{scene.update(opts);scene.syncGeometry()}
}
// Arena hydration emits many batches per paint. Retain only role changes
// needed for route ownership and measure the settled layout once per frame.
let pendingFrame=null;
let freshMains=new WeakSet();
function queueReconcile(){
    if(pendingFrame!==null)return;
    pendingFrame=w.requestAnimationFrame(()=>{
        pendingFrame=null;
        const changes=freshMains;
        freshMains=new WeakSet();
        reconcile(changes);
    });
}
function startWatch(){
    if(tree||typeof w.MutationObserver!=='function')return;
    tree=new w.MutationObserver(records=>{
        // Observe ownership changes, but unrelated native class churn does not
        // require a scene scan. Geometry/visibility classes remain watched below.
        let dirty=false;
        for(const r of records){
            if(r.attributeName==='class'&&!r.target.classList?.contains('obstudio-layer')&&!String(r.oldValue||'').split(/\s+/).includes('obstudio-layer'))continue;
            if(r.attributeName==='data-obstudio-role'&&(r.oldValue==='main'||r.target.getAttribute('data-obstudio-role')==='main'))freshMains.add(r.target);
            dirty=true;
        }
        if(dirty)queueReconcile();
    });
    tree.observe(root,{subtree:true,childList:true,attributes:true,attributeOldValue:true,attributeFilter:['data-obstudio-role','data-obstudio-scene','data-obstudio-owned-layer','class','hidden','aria-hidden','inert','open','data-state']});
    if(typeof w.ResizeObserver==='function')roleDims=new w.ResizeObserver(queueReconcile);
    roleStyle=new w.MutationObserver(queueReconcile);
    w.addEventListener('resize',reconcile,{passive:true});w.addEventListener('popstate',reconcile);w.addEventListener('hashchange',reconcile);
    sceneForced?.addEventListener('change',reconcile);sceneContrast?.addEventListener('change',reconcile);
    // Passive route receipts do not alter the native History API. Older
    // engines get a single pathname-only check, including quiet/reduced mode.
    if(w.navigation?.addEventListener)w.navigation.addEventListener('currententrychange',reconcile);
    else routePoll=w.setInterval(()=>{if(path!==null&&path!==(w.location?.pathname||''))reconcile()},250);
}
function stopWatch(){
    if(pendingFrame!==null)w.cancelAnimationFrame(pendingFrame);
    pendingFrame=null;
    freshMains=new WeakSet();
    tree?.disconnect();roleDims?.disconnect();roleStyle?.disconnect();
    tree=roleDims=roleStyle=null;path=blockedMain=blockedAnchor=watchedMain=lastLease=null;
    w.removeEventListener('resize',reconcile);w.removeEventListener('popstate',reconcile);w.removeEventListener('hashchange',reconcile);
    sceneForced?.removeEventListener('change',reconcile);sceneContrast?.removeEventListener('change',reconcile);
    w.navigation?.removeEventListener('currententrychange',reconcile);
    if(routePoll!==null){w.clearInterval(routePoll);routePoll=null;}
}
function apply(raw){
    const next=normalize(raw);
    if(opts&&opts.interactive!==next.interactive)removeScene();
    opts=next;
    if(opts.theme==='default'){
        stopWatch();removeScene();
        if(restore)attrs.forEach((name,i)=>{
            if(root.getAttribute(name)!==owned[i])return;
            if(restore[i]===null)root.removeAttribute(name);else root.setAttribute(name,restore[i]);
        });
        restore=owned=null;
        return;
    }
    if(!document.body)return;
    if(!restore)restore=attrs.map(k=>root.getAttribute(k));
    owned=[opts.theme,opts.accent,opts.surface,String(opts.quiet)];
    attrs.forEach((k,i)=>{if(root.getAttribute(k)!==owned[i])root.setAttribute(k,owned[i]);});
    startWatch();reconcile();
}
api.storage.onChanged.addListener((changes,area)=>{
    if(area==='local' && Object.prototype.hasOwnProperty.call(changes,key)) {
        revision++; apply(changes[key].newValue);
    }
});
const observed=revision; let initialized=false;
function initialRead(data) {
    if(initialized || revision!==observed || !data) return;
    initialized=true;apply(data[key]);
}
// Current preferences are authoritative, including an explicit Original choice.
// Legacy preferences are read only when the current value is missing/invalid.
// Persistence belongs to the background migration; this stale startup snapshot
// must never write over a newer storage.onChanged choice.
try {
    if(api===ff) {
        api.storage.local.get(['obsidianStudioVisualPrefsV1', 'arenaHarnessAppearanceV1']).then((all) => {
            try {
                const current = all && all.obsidianStudioVisualPrefsV1;
                const currentIsValid = current && typeof current === 'object' && !Array.isArray(current) && (current.theme === 'obsidian' || current.theme === 'default');
                const source = currentIsValid ? current : all && all.arenaHarnessAppearanceV1;
                initialRead({ obsidianStudioVisualPrefsV1: normalize(source) });
            } catch (_) { initialRead(all || {}); }
        }, () => {});
    } else {
        const result=api.storage.local.get(key,data=>{
            if(!api.runtime?.lastError) initialRead(data);
        });
        if(result && typeof result.then==='function') result.then(initialRead,()=>{});
    }
} catch (_) { /* Unavailable storage leaves Original unchanged. */ }
})();
