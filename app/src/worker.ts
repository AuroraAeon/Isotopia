import {parse,surface} from './math/braid.ts'
import {computeBraidEditDiff,type BraidEditDiff} from './math/braidDiff.ts'
import {invariants,verifyReductionInvariants,type Invariants} from './math/invariants.ts'
import {reduceBands,type Band} from './math/reduce.ts'
import {buffers,type Geometry} from './mesh/buffers.ts'
import {build,normalizeLayout,type Shape,type SurfaceInfo} from './mesh/model.ts'
import {buildLayoutMorph,type LayoutMorphData,type MorphPose} from './mesh/morph.ts'

export type Query={
  id:number
  word:string
  kind:'shape'|'math'
  shape:Shape
  reduced:boolean
  target?:number
  fromShape?:Shape
  fromPose?:MorphPose
  prevSurface?:SurfaceInfo
  prevReduced?:boolean
}

export type WorkerShapeResult={
  g:Geometry
  alt?:ReturnType<typeof reduceBands>
  morph?:LayoutMorphData
  diff?:BraidEditDiff
}

let previous:ReturnType<typeof parse>|undefined
let lastInputWord:string|undefined
let reduction:ReturnType<typeof reduceBands>|undefined
let lastTarget:number|undefined
let verifiedKey:string|undefined

function bandsKey(bands:Band[]):string{
  let s=''
  for(let k=0;k<bands.length;k++){
    if(k)s+=','
    const b=bands[k]
    s+=b.i+':'+b.j+':'+b.sign
  }
  return s
}

function hasCommonMismatch(before:Invariants,after:Invariants):boolean{
  if(before.determinant!==null&&after.determinant!==null&&before.determinant!==after.determinant)return true
  if(before.alexander!==null&&after.alexander!==null&&before.alexander!==after.alexander)return true
  if(before.span!==null&&after.span!==null&&before.span!==after.span)return true
  if(before.jones!==null&&after.jones!==null&&before.jones!==after.jones)return true
  if(before.jonesDegree!==null&&after.jonesDegree!==null&&before.jonesDegree!==after.jonesDegree)return true
  if(before.projectionLowerBound!==null&&after.projectionLowerBound!==null&&before.projectionLowerBound!==after.projectionLowerBound)return true
  if(before.coefficients!==null&&after.coefficients!==null){
    if(before.coefficients.length!==after.coefficients.length)return true
    for(let i=0;i<before.coefficients.length;i++)if(before.coefficients[i]!==after.coefficients[i])return true
  }
  return false
}

function addTransferable(set:Set<ArrayBuffer>,view:ArrayBufferView|null|undefined):void{
  if(!view)return
  const buf=view.buffer
  if(buf instanceof ArrayBuffer&&buf.byteLength>0){
    set.add(buf)
  }
}

function collectGeometryBuffers(set:Set<ArrayBuffer>,g:Geometry):void{
  addTransferable(set,g.positions)
  addTransferable(set,g.faces)
  addTransferable(set,g.normals)
  addTransferable(set,g.owner)
  addTransferable(set,g.ao)
  addTransferable(set,g.field)
  for(let l=0;l<g.loops.length;l++)addTransferable(set,g.loops[l])
  const t=g.tube
  addTransferable(set,t.vertices)
  addTransferable(set,t.normals)
  addTransferable(set,t.faces)
  addTransferable(set,t.group)
  addTransferable(set,t.ao)
  addTransferable(set,t.field)
}

export function collectTransferBuffers(g:Geometry,morph?:LayoutMorphData):ArrayBuffer[]{
  const transferSet=new Set<ArrayBuffer>()
  collectGeometryBuffers(transferSet,g)
  if(morph){
    collectGeometryBuffers(transferSet,morph.base)
    addTransferable(transferSet,morph.times)
    addTransferable(transferSet,morph.toAo)
    addTransferable(transferSet,morph.toField)
    addTransferable(transferSet,morph.toTubeAo)
    addTransferable(setOrThrow(transferSet),morph.toTubeField)
    for(let k=0;k<morph.keyframes.length;k++){
      const kf=morph.keyframes[k]
      addTransferable(transferSet,kf.positions)
      addTransferable(transferSet,kf.normals)
      addTransferable(transferSet,kf.tubeVertices)
      addTransferable(transferSet,kf.tubeNormals)
    }
    if(morph.finalRefined)collectGeometryBuffers(transferSet,morph.finalRefined)
  }
  return [...transferSet]
}

function setOrThrow(set:Set<ArrayBuffer>):Set<ArrayBuffer>{return set}

function geometryFromMorphEnd(morph:LayoutMorphData,surfaceInfo:SurfaceInfo):Geometry{
  const base=morph.base
  const lastKf=morph.keyframes[morph.keyframes.length-1]
  const pos=lastKf.positions
  let minX=Infinity,minY=Infinity,minZ=Infinity
  let maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity
  for(let i=0;i<pos.length;i+=3){
    const x=pos[i],y=pos[i+1],z=pos[i+2]
    if(x<minX)minX=x; if(x>maxX)maxX=x
    if(y<minY)minY=y; if(y>maxY)maxY=y
    if(z<minZ)minZ=z; if(z>maxZ)maxZ=z
  }
  if(!Number.isFinite(minX)){minX=minY=minZ=0;maxX=maxY=maxZ=0}
  return {
    ...base,
    positions:lastKf.positions,
    normals:lastKf.normals,
    ao:morph.toAo,
    field:morph.toField,
    min:[minX,minY,minZ],
    max:[maxX,maxY,maxZ],
    boundingRadius:lastKf.boundingRadius,
    surfaceInfo:morph.surfaceInfo??base.surfaceInfo??surfaceInfo,
    tube:{
      ...base.tube,
      vertices:lastKf.tubeVertices,
      normals:lastKf.tubeNormals,
      ao:morph.toTubeAo,
      field:morph.toTubeField,
    },
  }
}

export function handleQuery(data:Query):{result:WorkerShapeResult|Invariants|null;transfer:ArrayBuffer[]}{
  const {kind,word,shape,reduced,target,fromShape,fromPose,prevSurface,prevReduced}=data
  let parseMs=0
  if(!previous||(previous.word!==word&&lastInputWord!==word)){
    const p0=performance.now()
    previous=parse(word)
    parseMs=performance.now()-p0
    lastInputWord=word
    reduction=undefined
    lastTarget=undefined
    verifiedKey=undefined
  }
  const src=previous
  if(kind==='math'){
    const res=src.generators?invariants(src.generators,src.n):null
    return {result:res?{...res,computeMs:res.computeMs}:null,transfer:[]}
  }
  let reduceMs=0
  if(reduced&&src.generators&&(!reduction||target!==lastTarget)){
    const r0=performance.now()
    reduction=reduceBands(src.generators,src.n,target)
    reduceMs=performance.now()-r0
    lastTarget=target
    verifiedKey=undefined
  }
  const alt=reduced?reduction:undefined
  const s=alt?surface(src.n,alt.bands.map(({i,j,sign})=>({i,j,twist:sign}))):src
  if(s.count!==src.count||s.genus>src.genus)throw Error('Inconsistent reduction')
  if(reduced&&alt&&src.generators){
    const vKey=src.word+'|'+bandsKey(alt.bands)
    if(verifiedKey!==vKey){
      const check=verifyReductionInvariants(src.generators,src.n,alt.bands)
      if(!check.verified&&hasCommonMismatch(check.before,check.after)){
        throw Error(check.mismatchReason??'Inconsistent reduction invariants')
      }
      verifiedKey=vKey
    }
  }
  const fallbackSurfaceInfo:SurfaceInfo={n:s.n,bands:s.bands.map(b=>({i:b.i,j:b.j,twist:b.twist}))}
  const shouldMorph=Boolean(fromPose)||(Boolean(fromShape)&&normalizeLayout(fromShape!.layout)!==normalizeLayout(shape.layout))
  if(shouldMorph){
    const m0=performance.now()
    const morph=buildLayoutMorph(s,fromPose??fromShape!,shape)
    const morphMs=performance.now()-m0
    const g:Geometry=morph.finalRefined
      ?{...morph.finalRefined,surfaceInfo:morph.surfaceInfo??morph.finalRefined.surfaceInfo??fallbackSurfaceInfo}
      :geometryFromMorphEnd(morph,fallbackSurfaceInfo)
    if(!morph.finalRefined){
      g.timings={...g.timings,buildMs:morphMs}
    }
    g.timings.parseMs=parseMs
    g.timings.reduceMs=reduceMs
    g.timings.totalMs=parseMs+reduceMs+g.timings.buildMs+g.timings.smoothMs+g.timings.refineMs+g.timings.bufferMs
    g.buildTime=g.timings.totalMs
    const transfer=collectTransferBuffers(g,morph)
    return {result:{g,alt,morph},transfer}
  }
  const g=buffers(build(s,shape))
  g.timings.parseMs=parseMs
  g.timings.reduceMs=reduceMs
  g.timings.totalMs=parseMs+reduceMs+g.timings.buildMs+g.timings.smoothMs+g.timings.refineMs+g.timings.bufferMs
  g.buildTime=g.timings.totalMs
  const transfer=collectTransferBuffers(g)
  if(prevSurface){
    const diff=computeBraidEditDiff(prevSurface,g.surfaceInfo,reduced||Boolean(prevReduced))
    return {result:{g,alt,diff},transfer}
  }
  return {result:{g,alt},transfer}
}

if(typeof self!=='undefined'){
  self.onmessage=({data}:MessageEvent<Query>)=>{
    const {id,kind}=data
    try{
      const {result,transfer}=handleQuery(data)
      if(transfer.length>0)self.postMessage({id,kind,result},{transfer})
      else self.postMessage({id,kind,result})
    }catch(error){self.postMessage({id,kind,error:error instanceof Error?error.message:String(error)})}
  }
}
