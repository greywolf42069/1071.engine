// SPDX-License-Identifier: MIT
// 1071.engine 0.1.0 | classic browser script, no dependencies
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

 return Object.freeze({advance,pixelCap,nextRatio,frameProbe})
})()
