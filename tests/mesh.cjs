// Pass an absolute path to a compatible Three.js CommonJS build.
const assert=require('node:assert/strict')
const T=require(process.argv[2]||'three')
const fs=require('node:fs')
const source=fs.readFileSync(require('node:path').join(__dirname,'../core.js'),'utf8')
const {roundedBox}=require('node:vm').runInNewContext(source+';Engine1071')
assert.throws(()=>roundedBox(T,1,1,1,.5),/Invalid/)
for(const [w,h,d,r] of [[2.86,.085,1.13,.012],[.78,.05,3.2,.009],[1,1,1,.1]]){
 const g=roundedBox(T,w,h,d,r)
 g.scale(w,h,d)
 g.computeBoundingBox()
 const size=g.boundingBox.getSize(new T.Vector3())
 assert(size.distanceTo(new T.Vector3(w,h,d))<1e-5)
 const inner=size.clone().multiplyScalar(.5).addScalar(-r)
 const lo=inner.clone().negate(),p=new T.Vector3(),n=p.clone()
 const {position,normal,uv}=g.attributes
 for(let i=0;i<position.count;i++){
  p.fromBufferAttribute(position,i)
  const delta=p.clone().sub(p.clone().clamp(lo,inner))
  assert(Math.abs(delta.length()-r)<1e-5)
  assert(n.fromBufferAttribute(normal,i).dot(delta.normalize())>.999)
  for(const v of [uv.getX(i),uv.getY(i)])assert(v>=0&&v<=1)
 }
 g.dispose()
}
console.log('Rounded box bounds, radii, normals and UVs passed')
const vessel=require('node:vm').runInNewContext(source+';Engine1071.vessel')
assert.throws(()=>vessel(T,[[0,0,1],[1,1,1]]),/Invalid/)
const bowl=vessel(T,[[.3,0,.2],[.4,.2,.25],[.35,.2,.21],[.02,.04,.02]],48,3)
assert.equal(bowl.index.count,48*3*6)
const {normal,position}=bowl.attributes
assert(normal.getX(0)>0&&normal.getX(144)<0)
assert([...position.array,...normal.array].every(Number.isFinite))
assert(Array.from(bowl.index.array).every(i=>i<position.count))
bowl.dispose()
console.log('Vessel winding, seam and inner wall passed')
const pillow=require('node:vm').runInNewContext(source+';Engine1071.pillow')
for(const axis of ['x','y','z']){
 const g=pillow(T,axis,14)
 g.computeBoundingBox()
 const size=g.boundingBox.getSize(new T.Vector3())
 assert(Math.abs(size[axis]-1)<1e-5)
 assert(size.toArray().every(v=>v>.9&&v<1.05))
 assert.equal(g.index.count/3,1008)
 for(const a of Object.values(g.attributes))assert([...a.array].every(Number.isFinite))
 for(const v of g.attributes.uv.array)assert(v>=0&&v<=1)
 g.dispose()
}
console.log('Pillow scale, topology and UV bounds passed')
