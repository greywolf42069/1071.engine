// SPDX-License-Identifier: MIT
// 1071.engine 0.6.0 | classic browser script, no dependencies
const Engine1071=(()=>{
 'use strict'
 function pixelCap(width,height,dpr,coarse=false){
  if(![width,height,dpr].every(v=>Number.isFinite(v)&&v>0))throw new RangeError('Expected positive viewport dimensions and DPR')
  return Math.min(dpr,1.55,Math.sqrt((coarse?845000:1510000)/(width*height)))
 }
 // elapsedMs covers the last 24 live frames.
 function nextRatio(ratio,cap,elapsedMs){
  const floor=Math.min(cap,.65)
  const target=elapsedMs>760?ratio*.81:elapsedMs<455?ratio*1.079:ratio
  return Math.max(floor,Math.min(cap,target))
 }
 // Returning false interrupts this frame immediately, e.g. on pause.
 function advance(elapsedMs,step){
  let remaining=Math.max(0,Math.min(.25,elapsedMs/1000)),count=0
  while(remaining>1e-12){
   const dt=Math.min(remaining,1/60)
   remaining-=dt
   count++
   if(step(dt)===false)break
  }
  return count
 }
function frameProbe(renderer){
 const gl=renderer.getContext?.()
 const ext=gl?.createQuery&&gl.getExtension('EXT_disjoint_timer_query_webgl2')
 let measuring=false,query=null,gpu=null,stamp=0,sim=0,cpu=0,n=0
 return {
  start(){stamp=performance.now()},
  draw(){
   const now=performance.now();sim+=now-stamp;stamp=now
   if(!ext)return
   if(query&&gl.getQueryParameter(query,gl.QUERY_RESULT_AVAILABLE)){
    gpu=gl.getParameter(ext.GPU_DISJOINT_EXT)?null:gl.getQueryParameter(query,gl.QUERY_RESULT)/1e6
    gl.deleteQuery(query);query=null
   }
   if(!query&&n%8===0){
    query=gl.createQuery()
    if(query){gl.beginQuery(ext.TIME_ELAPSED_EXT,query);measuring=true}
   }
  },
  end(){
   if(measuring){gl.endQuery(ext.TIME_ELAPSED_EXT);measuring=false}
   cpu+=performance.now()-stamp;n++
  },
  summary(){
   if(!n)return 'Sim — · CPU draw — · GPU —'
   const msg='Sim '+(sim/n).toFixed(1)+' ms · CPU draw '+(cpu/n).toFixed(1)+' ms · GPU '+(gpu===null?'—':gpu.toFixed(1)+' ms')
   sim=cpu=n=0;return msg
  }
 }
}

 // Use caller-owned objects in per-frame paths.
 function stick(dx,dy,travel,out={}){
  if(!(travel>0&&Number.isFinite(travel)))throw new RangeError('Expected positive stick travel')
  const d=Math.max(travel,Math.hypot(dx,dy))
  out.x=dx/d;out.z=dy/d
  return out
 }
 function axes(keys,x=0,z=0,deadzone=.105,out={}){
  x+=Number(!!keys.KeyD)-Number(!!keys.KeyA)
  z+=Number(!!keys.KeyS)-Number(!!keys.KeyW)
  let m=Math.hypot(x,z)
  if(m<deadzone)x=z=m=0
  out.x=x;out.z=z;out.m=m
  return out
 }
 // Rectangles use [minX,maxX,minZ,maxZ]. Exact contact is allowed.
 function blocked(rects,x,z,padding=0){
  for(let i=0;i<rects.length;i++){
   const r=rects[i]
   if(x>r[0]-padding&&x<r[1]+padding&&z>r[2]-padding&&z<r[3]+padding)return true
  }
  return false
 }
 function slide(position,dx,dz,rects,padding=0){
  if(!blocked(rects,position.x+dx,position.z,padding))position.x+=dx
  if(!blocked(rects,position.x,position.z+dz,padding))position.z+=dz
  return position
 }
 // Yaw zero looks toward -Z. Rotate the source into the listener's right axis.
 function stereo(dx,dz,yaw,volume=1,out={}){
  const d=Math.max(1,Math.hypot(dx,dz))
  out.pan=.77*(dx*Math.cos(yaw)-dz*Math.sin(yaw))/d
  out.gain=volume/(1+.16*d)
  return out
 }
 function soundField(context,bus){
  const active=new Set(),mix={}
  function update(listener,yaw){
   for(const v of active){
    stereo(v.x-listener.x,v.z-listener.z,yaw,v.volume,mix)
    if(Math.abs(v.pan-mix.pan)>.001){
     v.pan=mix.pan;v.p.pan.setTargetAtTime(v.pan,context.currentTime,.025)
    }
    if(Math.abs(v.gain-mix.gain)>.0001){
     v.gain=mix.gain;v.g.gain.setTargetAtTime(v.gain,context.currentTime,.025)
    }
   }
  }
  function play(buffer,x,z,volume,listener,yaw){
   const source=context.createBufferSource(),p=context.createStereoPanner(),g=context.createGain()
   const v={source,p,g,x,z,volume,...stereo(x-listener.x,z-listener.z,yaw,volume,mix)}
   source.buffer=buffer;p.pan.value=v.pan;g.gain.value=v.gain
   source.connect(p).connect(g).connect(bus)
   source.onended=()=>{
    if(!active.delete(v))return
    source.onended=null;source.disconnect();p.disconnect();g.disconnect()
   }
   active.add(v)
   try{source.start()}catch(error){source.onended();throw error}
   return source
  }
  function clear(){
   for(const v of active){v.source.stop();v.source.onended?.()}
  }
  return {play,update,clear,get size(){return active.size}}
 }
 // Unit box scaled by the caller. Map edge loops into a constant world radius.
 function roundedBox(T,width,height,depth,radius,segments=2){
  const sizes=[width,height,depth]
  if(!sizes.every(n=>Number.isFinite(n)&&n>0)||!(radius>0&&radius<Math.min(...sizes)/2)||
     !Number.isInteger(segments)||segments<1||segments>12)throw new RangeError('Invalid box dimensions, radius or segment count')
  const n=2*segments+1,geo=new T.BoxGeometry(1,1,1,n,n,n)
  const {position,normal,uv}=geo.attributes
  const p=new T.Vector3(),q=p.clone(),size=new T.Vector3(...sizes)
  const inner=size.clone().multiplyScalar(.5).addScalar(-radius)
  const min=inner.clone().negate()
  function remap(t,length){
   const k=Math.round((t+.5)*n)
   return k<=segments?-.5+radius*k/(segments*length):.5-radius*(n-k)/(segments*length)
  }
  for(let i=0;i<position.count;i++){
   const side=normal.getX(i)!==0,top=normal.getY(i)!==0
   p.fromBufferAttribute(position,i)
   p.set(remap(p.x,width),remap(p.y,height),remap(p.z,depth)).multiply(size)
   q.copy(p).clamp(min,inner)
   p.sub(q).normalize()
   normal.setXYZ(i,p.x*width,p.y*height,p.z*depth)
   p.multiplyScalar(radius).add(q).divide(size)
   position.setXYZ(i,p.x,p.y,p.z)
   uv.setXY(i,.5+remap(uv.getX(i)-.5,side?depth:width),.5+remap(uv.getY(i)-.5,top?depth:height))
  }
  for(let i=0;i<normal.count;i++){
   p.fromBufferAttribute(normal,i).normalize()
   normal.setXYZ(i,p.x,p.y,p.z)
  }
  return geo
 }
 // Closed perimeter rings, bottom to rim to inner floor. Each row is [halfWidth,y,halfDepth].
 function vessel(T,profile,segments=48,exponent=2){
  if(!Array.isArray(profile)||profile.length<2||!Number.isInteger(segments)||segments<8||segments>256||
     !Number.isFinite(exponent)||exponent<2||exponent>12||
     profile.some(row=>!Array.isArray(row)||row.length!==3||!row.every(Number.isFinite)||row[0]<=0||row[2]<=0))
   throw new RangeError('Invalid vessel profile')
  const vertices=[],uv=[],indices=[]
  for(let j=0;j<profile.length;j++){
   const [w,y,d]=profile[j]
   for(let i=0;i<segments;i++){
    const angle=i*Math.PI*2/segments,x=Math.cos(angle),z=Math.sin(angle)
    const r=(Math.abs(x)**exponent+Math.abs(z)**exponent)**(-1/exponent)
    vertices.push(w*x*r,y,d*z*r)
    uv.push(.5+.5*x*r,.5+.5*z*r)
    if(j){
     const a=(j-1)*segments+i,b=(j-1)*segments+(i+1)%segments
     indices.push(a,a+segments,b,b,a+segments,b+segments)
    }
   }
  }
  const g=new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute(vertices,3))
  g.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  g.setIndex(indices);g.computeVertexNormals()
  return g
 }
 // Unit soft shell. Thickness is along the requested local axis.
 function pillow(T,axis='y',segments=14){
  if(!['x','y','z'].includes(axis)||!Number.isInteger(segments)||segments<6||segments>48)
   throw new RangeError('Invalid pillow axis or subdivisions')
  const geo=new T.BoxGeometry(1,1,1,segments,2,segments)
  const {position:p,uv}=geo.attributes
  for(let i=0;i<p.count;i++){
   const u=2*p.getX(i),v=2*p.getZ(i),side=2*p.getY(i)
   const edge=Math.max(Math.abs(u),Math.abs(v))
   const fill=Math.max(0,(1-u*u)*(1-v*v))**.42
   const crease=.055*Math.sin(16*u+3*v)*Math.cos(13*v-u)*edge*edge
   const hem=side===0?1:.978
   const x=u*.5*hem*(1-.048*(1-v*v))
   const z=v*.5*hem*(1-.056*(1-u*u))
   const y=.5*side*(.082+.918*fill+crease)
   p.setXYZ(i,x,y,z)
   uv.setXY(i,.5+.5*u,.5-.5*v)
  }
  geo.computeVertexNormals()
  if(axis==='x')geo.rotateZ(-Math.PI/2)
  if(axis==='z')geo.rotateX(Math.PI/2)
  return geo
 }
 return Object.freeze({pillow,vessel,roundedBox,stereo,soundField,stick,axes,blocked,slide,advance,pixelCap,nextRatio,frameProbe})
})()
