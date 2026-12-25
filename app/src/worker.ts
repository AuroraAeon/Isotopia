import {parse,surface} from './math/braid.ts'
import {invariants,verifyReductionInvariants,type Invariants} from './math/invariants.ts'
import {reduceBands,type Band} from './math/reduce.ts'
import {build} from './mesh/model.ts'
import {buffers} from './mesh/buffers.ts'
import type {Shape} from './mesh/model.ts'

export type Query={id:number;word:string;kind:'shape'|'math';shape:Shape;reduced:boolean;target?:number}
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

self.onmessage=({data}:MessageEvent<Query>)=>{
  const {id,kind,word,shape,reduced,target}=data
  try{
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
      self.postMessage({id,kind,result:res?{...res,computeMs:res.computeMs}:null})
      return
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
    const g=buffers(build(s,shape)), t=g.tube
    g.timings.parseMs=parseMs
    g.timings.reduceMs=reduceMs
    g.timings.totalMs=parseMs+reduceMs+g.timings.buildMs+g.timings.smoothMs+g.timings.refineMs+g.timings.bufferMs
    g.buildTime=g.timings.totalMs
    const transfer=[g.positions,g.faces,g.normals,g.owner,g.ao,g.field,t.vertices,t.normals,t.faces,t.group,t.ao,t.field,...g.loops].map(a=>a.buffer)
    self.postMessage({id,kind,result:{g,alt}}, {transfer})
  }catch(error){self.postMessage({id,kind,error:error instanceof Error?error.message:String(error)})}
}
