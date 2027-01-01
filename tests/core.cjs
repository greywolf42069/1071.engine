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
const {stick,axes,blocked,slide}=engine
const sample={}
assert.equal(stick(3,4,10,sample),sample)
assert.equal(sample.x,.3)
assert.equal(stick(6,8,5).z,.8)
assert.throws(()=>stick(1,1,0),/positive/)
assert.equal(axes({},.1,0).m,0)
assert.equal(axes({KeyW:true},0,1).m,0)
assert.equal(axes({KeyW:true,KeyD:true}).m,Math.SQRT2)
const wall=[[1,2,-2,2]]
assert.equal(blocked(wall,.75,0,.25),false)
assert.equal(blocked(wall,.76,0,.25),true)
const position={x:.75,y:4,z:0}
assert.equal(slide(position,.05,.1,wall,.25),position)
assert.deepEqual(position,{x:.75,y:4,z:.1})
console.log('Input and sliding passed')
const {stereo,soundField}=engine
assert.equal(stereo(2,0,0).pan,.77)
assert.equal(stereo(2,0,Math.PI).pan,-.77)
assert.equal(stereo(0,0,0).pan,0)
assert(stereo(0,8,0).gain<stereo(0,2,0).gain)
let disconnected=0,changes=[]
function node(){
 const param={setTargetAtTime(v){changes.push(v)}}
 return {pan:param,gain:param,connect(n){return n},disconnect(){disconnected++},start(){},stop(){}}
}
const field=soundField({currentTime:0,createBufferSource:node,createGain:node,createStereoPanner:node},{})
const listener={x:0,z:0}
const cue=field.play({},2,0,1,listener,0)
field.update(listener,0);assert.equal(changes.length,0)
field.update(listener,Math.PI);assert.deepEqual(changes,[-.77])
listener.x=-2;field.update(listener,Math.PI);assert.equal(changes.length,2)
cue.onended();assert.equal(field.size,0)
field.play({},0,0,.5,listener,0)
field.clear();field.clear()
assert.equal(field.size,0);assert.equal(disconnected,6)
console.log('Stereo orientation, attenuation and disposal passed')
