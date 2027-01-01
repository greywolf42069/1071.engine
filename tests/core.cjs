const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const {runInNewContext}=require('node:vm')
const path=require('node:path')
const engine=runInNewContext(readFileSync(path.join(__dirname,'../core.js'),'utf8')+';Engine1071',{performance})
const {advance,pixelCap,nextRatio,frameProbe}=engine
for(const hz of [30,60,90,120,144]){
 let distance=0
 for(let i=0;i<hz;i++) advance(1000/hz,dt=>{
  assert(dt>0&&dt<=1/60)
  distance+=dt*3
 })
 assert(Math.abs(distance-3)<1e-9)
}
assert.equal(advance(900,()=>{}),15)
assert.equal(advance(-1,()=>{}),0)
assert.equal(advance(100,()=>false),1)
assert.equal(pixelCap(320,480,3,true),1.55)
assert.throws(()=>pixelCap(0,320,2),/positive/)
const cap=pixelCap(3840,2160,2,true)
assert(cap<.65)
assert.equal(nextRatio(cap,cap,900),cap)
assert.equal(nextRatio(1,1.5,761),.81)
assert.equal(nextRatio(1,1.5,760),1)
assert.equal(nextRatio(1,1.5,455),1)
assert.equal(nextRatio(1,1.5,454),1.079)
assert.equal(nextRatio(.66,1,800),.65)
const p=frameProbe({})
p.start();p.draw();p.end()
assert.match(p.summary(),/GPU —/)
assert(!p.summary().includes('NaN'))
console.log('1071.engine core passed')
