import {BufferGeometry,BufferAttribute,CatmullRomCurve3,Color,DoubleSide,Mesh,MeshBasicMaterial,OrthographicCamera,PerspectiveCamera,Quaternion,Scene,Vector2,Vector3,WebGLRenderer,Matrix4} from 'three'
import {computeBraidEditDiff,computeDiffVertexWeights,type BraidEditDiff} from '../math/braidDiff.ts'
import type {Geometry} from '../mesh/buffers.ts'
import type {SurfaceInfo} from '../mesh/model.ts'
import {extractMorphPose,sampleMorphFrame,type LayoutMorphData,type MorphPose} from '../mesh/morph.ts'
import {initialLook,still,tint,type Look,type RenderMetrics,type Ride,type ViewAction} from './style.ts'
import {apply,material,recreate,wireMaterial} from './material.ts'
import {software,softwareParticles} from './software.ts'
import {
  PARTICLE_BUDGET_CPU,
  PARTICLE_BUDGET_GPU,
  captureFlightSnapshot,
  createParticleSeeds,
  permuteParticleField,
  sampleDiffKnotField,
  sampleKnotField,
  selectStratifiedIndices,
  transitionProfileFor,
  type FlightParams,
  type ParticleField,
  type TransitionMode,
  type TransitionPhase,
  type TransitionProfile,
  type TransitionReason,
  type TransitionTiming,
} from './particles.ts'
import {ParticlePass} from './particlePass.ts'

export type AxisKey = 'posX' | 'negX' | 'posY' | 'negY' | 'posZ' | 'negZ'
export type CameraQuaternion = [number, number, number, number]
const ROT_INTERP_SECONDS = 0.28
const LAYOUT_MORPH_SECONDS = 0.78

export type TransitionStatus = {
  phase: TransitionPhase
  reason: TransitionReason
  mode: TransitionMode
  seq: number
}

export type SetModelDiffMeta = {
  prevSurface?: SurfaceInfo
  nextSurface?: SurfaceInfo
  diff?: BraidEditDiff
}

interface TimerQueryExt{
  readonly TIME_ELAPSED_EXT:number
  readonly GPU_DISJOINT_EXT:number
}

function geometry(vertices:Float32Array, normals:Float32Array, indices:Uint32Array){
  const geo=new BufferGeometry()
  geo.setAttribute('position',new BufferAttribute(vertices,3))
  geo.setAttribute('normal',new BufferAttribute(normals,3))
  geo.setIndex(new BufferAttribute(indices,1))
  return geo
}
const clamp=(v:number,min:number,max:number)=>Math.min(max,Math.max(min,v))
const home=()=>new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(new Vector3(4,-7,3.6),new Vector3(),new Vector3(0,0,1)))
function axisTargetQuaternion(axis:AxisKey){
  const eye=axis==='posX'?new Vector3(1,0,0):axis==='negX'?new Vector3(-1,0,0):axis==='posY'?new Vector3(0,1,0):axis==='negY'?new Vector3(0,-1,0):axis==='posZ'?new Vector3(0,0,1):new Vector3(0,0,-1)
  const up=(axis==='posZ'||axis==='negZ')?new Vector3(0,1,0):new Vector3(0,0,1)
  return new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(eye,new Vector3(),up))
}
export function getAxisTargetQuaternion(axis:AxisKey):CameraQuaternion{
  const q=axisTargetQuaternion(axis)
  return [q.x,q.y,q.z,q.w]
}
const v2=(e:PointerEvent)=>new Vector2(e.clientX,e.clientY)
function lookFieldKey(look:Look){
  return`${look.front}|${look.back}|${look.edge}|${look.ground}|${Number(look.surface)}|${Number(look.boundary)}|${Number(look.wire)}|${Number(look.twoSided)}|${Number(look.colors)}`
}
function cloneField(src:ParticleField):ParticleField{
  return{
    count:src.count,
    pos:new Float32Array(src.pos),
    col:new Float32Array(src.col),
    delay:new Float32Array(src.delay),
    boundingRadius:src.boundingRadius,
  }
}
function modelBounds(model:Geometry){
  const mid=new Vector3((model.min[0]+model.max[0])*.5,(model.min[1]+model.max[1])*.5,(model.min[2]+model.max[2])*.5)
  const withRadius=model as Geometry & {boundingRadius?:number}
  let br=withRadius.boundingRadius
  if(typeof br!=='number'||!Number.isFinite(br)){
    const positions=model.positions,mx=mid.x,my=mid.y,mz=mid.z
    let sq=0
    for(let i=0;i<positions.length;i+=3){
      const dx=positions[i]-mx,dy=positions[i+1]-my,dz=positions[i+2]-mz
      const d2=dx*dx+dy*dy+dz*dz
      if(d2>sq)sq=d2
    }
    br=Math.sqrt(sq)
  }
  return{mid,radius:br+model.radius*1.4}
}
function lerpFloat32(a:Float32Array,b:Float32Array,t:number,out:Float32Array){
  const n=Math.min(a.length,b.length,out.length)
  for(let i=0;i<n;i++)out[i]=a[i]+(b[i]-a[i])*t
}
function ensureFloat32Buf(existing:Float32Array|undefined,len:number){
  return existing&&existing.length===len?existing:new Float32Array(len)
}
function buildMorphFinalGeometry(morph:LayoutMorphData):Geometry{
  if(morph.finalRefined){
    return{
      ...morph.finalRefined,
      surfaceInfo:morph.surfaceInfo??morph.finalRefined.surfaceInfo,
    }
  }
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
  return{
    ...base,
    positions:lastKf.positions,
    normals:lastKf.normals,
    ao:morph.toAo,
    field:morph.toField,
    min:[minX,minY,minZ],
    max:[maxX,maxY,maxZ],
    boundingRadius:lastKf.boundingRadius,
    surfaceInfo:morph.surfaceInfo??base.surfaceInfo,
    tube:{
      ...base.tube,
      vertices:lastKf.tubeVertices,
      normals:lastKf.tubeNormals,
      ao:morph.toTubeAo,
      field:morph.toTubeField,
    },
  }
}
function setDiffWeightAttribute(geo:BufferGeometry,vertCount:number,weights?:Float32Array){
  const existing=geo.getAttribute('aDiffWeight') as BufferAttribute|undefined
  const useWeights=Boolean(weights&&weights.length>=vertCount)
  if(existing&&existing.array.length===vertCount&&existing.itemSize===1){
    const arr=existing.array as Float32Array
    if(useWeights)arr.set(weights!.subarray(0,vertCount))
    else arr.fill(1)
    existing.needsUpdate=true
    return
  }
  const buf=new Float32Array(vertCount)
  if(useWeights)buf.set(weights!.subarray(0,vertCount))
  else buf.fill(1)
  const attr=new BufferAttribute(buf,1)
  attr.needsUpdate=true
  geo.setAttribute('aDiffWeight',attr)
}
export class Viewer {
  private host:HTMLElement
  private canvas=document.createElement('canvas')
  private soft=document.createElement('canvas')
  private gpu?:WebGLRenderer
  private pass:ParticlePass|null=null
  private cpu=false
  private model?:Geometry
  private pendingModel?:Geometry
  private scene=new Scene()
  private skin=new Mesh(new BufferGeometry(),material())
  private link=new Mesh(new BufferGeometry(),material(true))
  private wire=new Mesh(this.skin.geometry,wireMaterial())
  private highlight=new Mesh(new BufferGeometry(),new MeshBasicMaterial({color:0xffc55d,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,side:DoubleSide}))
  private ortho=new OrthographicCamera()
  private lens=new PerspectiveCamera()
  private rotation=home()
  private pan=new Vector2()
  private zoom=1
  private mid=new Vector3()
  private radius=2
  private fitInterp=false
  private fromMid=new Vector3()
  private toMid=new Vector3()
  private fromRadius=2
  private toRadius=2
  private fromPan=new Vector2()
  private toPan=new Vector2()
  private fromZoom=1
  private toZoom=1
  private rotInterp=false
  private fromRot=new Quaternion()
  private toRot=new Quaternion()
  private rotInterpT=0
  private rotFromPan=new Vector2()
  private rotFromZoom=1
  private cameraListeners=new Set<(q:CameraQuaternion)=>void>()
  private lastEmittedQuat:CameraQuaternion=[0,0,0,1]
  private look=initialLook
  private ride=still
  private angle=0
  private path?:CatmullRomCurve3
  private band=-1
  private frame=0
  private last=0
  private active=true
  private spin=false
  private isMoving=false
  private touched=new Map<number,Vector2>()
  private abort=new AbortController()
  private resize:ResizeObserver
  private intersection:IntersectionObserver
  private busyTimer=0
  private quick=false
  private width=0
  private height=0
  private lastZoom=-1
  private lastBackend=''
  private lastReportedLost=-1
  private lastReportAt=0
  private contextLostCount=0
  private timerExt:TimerQueryExt|null=null
  private gpuQuery:WebGLQuery|null=null
  private gpuQueryPending=false
  private lastGpuMs:number|null=null
  private lastFrameMs=0
  private fps=0
  private fpsFrames=0
  private fpsWindowStart=0
  private lastDpr=1
  private lastDrawCalls=0
  private lastTriangles=0
  private phase:TransitionPhase='idle'
  private reason:TransitionReason='none'
  private transitionMode:TransitionMode='global'
  private activeProfile:TransitionProfile=transitionProfileFor('none')
  private dissolveProgress=0
  private flightTime=0
  private settleProgress=0
  private seq=0
  private pendingSeq=false
  private diffPrevWeights?:Float32Array
  private diffPrevTubeWeights?:Float32Array
  private diffNextWeights?:Float32Array
  private diffNextTubeWeights?:Float32Array
  private activeMorph:LayoutMorphData|null=null
  private morphElapsed=0
  private morphSampledT=0
  private morphPosBuf?:Float32Array
  private morphNormBuf?:Float32Array
  private morphAoBuf?:Float32Array
  private morphFieldBuf?:Float32Array
  private morphTubePosBuf?:Float32Array
  private morphTubeNormBuf?:Float32Array
  private morphTubeAoBuf?:Float32Array
  private morphTubeFieldBuf?:Float32Array
  private cachedField:{model:Geometry;key:string;field:ParticleField}|null=null
  private seeds:Float32Array=createParticleSeeds(PARTICLE_BUDGET_GPU)
  private fromField?:ParticleField
  private toField?:ParticleField
  private cpuPicks:Uint32Array=new Uint32Array(0)
  private readonly bufSize=new Vector2()
  private readonly tmpColor=new Color()
  private report:(os:string,zoom:number,metrics?:RenderMetrics)=>void
  private error:(msg:string)=>void
  constructor(host:HTMLElement,report:(os:string,zoom:number,metrics?:RenderMetrics)=>void,error:(msg:string)=>void){
    this.host=host;this.report=report;this.error=error
    this.lastEmittedQuat=[this.rotation.x,this.rotation.y,this.rotation.z,this.rotation.w]
    const signal=this.abort.signal
    this.cpu=!this.createRenderer()
    host.replaceChildren(this.cpu?this.soft:this.canvas)
    this.syncDataset()
    this.canvas.addEventListener('webglcontextlost',e=>{
      e.preventDefault()
      this.contextLostCount++
      this.gpuQuery=null;this.gpuQueryPending=false;this.timerExt=null;this.lastGpuMs=null
      this.pass?.dispose();this.pass=null
      this.fallback()
    },{signal})
    this.canvas.addEventListener('webglcontextrestored',()=>{
      this.restoreWebGL()
    },{signal})
    this.scene.add(this.skin,this.link,this.wire,this.highlight)
    this.highlight.visible=false;this.highlight.frustumCulled=false
    this.wire.renderOrder=3;this.highlight.renderOrder=2
    this.skin.material.polygonOffset=true;this.skin.material.polygonOffsetFactor=1;this.skin.material.polygonOffsetUnits=1
    this.resize=new ResizeObserver(()=>this.invalidate());this.resize.observe(host)
    this.intersection=new IntersectionObserver(entries=>{this.active=entries[entries.length-1].isIntersecting;this.visibility()});this.intersection.observe(host)
    document.addEventListener('visibilitychange',this.visibility,{signal})
    host.addEventListener('pointerdown',e=>{
      if(this.ride.on||this.touched.size>=2)return
      this.fitInterp=false;this.cancelRotInterp()
      e.preventDefault();host.focus({preventScroll:true});host.setPointerCapture(e.pointerId)
      this.touched.set(e.pointerId,v2(e));host.dataset.drag='true'
    },{signal})
    host.addEventListener('pointermove',this.move,{signal})
    const end=(e:PointerEvent)=>{this.touched.delete(e.pointerId);if(!this.touched.size)delete host.dataset.drag}
    for(const which of ['pointerup','lostpointercapture','pointercancel'] as const)host.addEventListener(which,end,{signal})
    host.addEventListener('wheel',e=>{
      if(e.ctrlKey&&e.deltaMode!==0||this.ride.on)return
      this.fitInterp=false;this.cancelRotInterp()
      e.preventDefault();const d=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?400:1)
      this.scale(Math.exp(clamp(-d*.0016,-.7,.7)));this.fast()
    },{signal,passive:false})
    host.addEventListener('contextmenu',e=>e.preventDefault(),{signal})
    host.addEventListener('dblclick',()=>this.action('fit'),{signal})
    host.addEventListener('keydown',e=>{
      const cmd:Record<string,ViewAction>={ArrowLeft:'left',ArrowRight:'turn',ArrowUp:'up',ArrowDown:'down','+':'in','=':'in','-':'out','0':'reset',Home:'fit'}
      if(!e.ctrlKey&&!e.altKey&&Object.hasOwn(cmd,e.key)){e.preventDefault();this.action(cmd[e.key])}
    },{signal})
    this.visibility()
  }
  private prefersReducedMotion(){
    return typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
  private smootherstep(u:number){
    const x=clamp(u,0,1)
    return x*x*x*(x*(x*6-15)+10)
  }
  private startClockIfIdle(){
    if(!this.frame)this.last=performance.now()
  }
  private sampleOrCachedField(model:Geometry):ParticleField{
    const key=lookFieldKey(this.look)
    if(this.cachedField&&this.cachedField.model===model&&this.cachedField.key===key){
      return cloneField(this.cachedField.field)
    }
    const sampled=sampleKnotField(model,this.look,PARTICLE_BUDGET_GPU,this.seeds)
    this.cachedField={model,key,field:cloneField(sampled)}
    return sampled
  }
  private updateFitInterp(flightSpan:number){
    if(!this.fitInterp)return
    const frac=flightSpan>1e-6?clamp(this.flightTime/flightSpan,0,1):1
    const e=this.smootherstep(frac)
    this.mid.lerpVectors(this.fromMid,this.toMid,e)
    this.radius=this.fromRadius+(this.toRadius-this.fromRadius)*e
    this.pan.lerpVectors(this.fromPan,this.toPan,e)
    const lz0=Math.log(Math.max(this.fromZoom,1e-4))
    const lz1=Math.log(Math.max(this.toZoom,1e-4))
    this.zoom=Math.exp(lz0+(lz1-lz0)*e)
    if(frac>=1){
      this.mid.copy(this.toMid)
      this.radius=this.toRadius
      this.pan.copy(this.toPan)
      this.zoom=this.toZoom
      this.fitInterp=false
    }
  }
  private transitionTiming():TransitionTiming{
    return{
      enabled:this.look.transitions,
      dissolveSpeed:this.look.dissolveSpeed,
      flightSpeed:this.look.flightSpeed,
      settleSpeed:this.look.settleSpeed,
    }
  }
  private transitionsAllowed(){
    return this.look.transitions&&!this.prefersReducedMotion()
  }
  private syncDataset(){
    this.host.dataset.transitionState=this.phase
    this.host.dataset.transitionReason=this.reason
    this.host.dataset.transitionMode=this.transitionMode
    this.host.dataset.transitionSeq=String(this.seq)
  }
  getTransitionState():TransitionStatus{
    return{phase:this.phase,reason:this.reason,mode:this.transitionMode,seq:this.seq}
  }
  getCurrentMorphPose():MorphPose|undefined{
    if(this.phase==='morphing'&&this.reason==='layout-morph'&&this.activeMorph){
      return extractMorphPose(this.activeMorph,this.morphSampledT)
    }
    return undefined
  }
  private createRenderer(){
    try{
      const context=this.canvas.getContext('webgl2',{antialias:true,alpha:true,preserveDrawingBuffer:false,powerPreference:'high-performance'})
      if(context&&!context.isContextLost()){
        this.gpu=new WebGLRenderer({canvas:this.canvas,context,alpha:true,antialias:true})
        this.timerExt=context.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExt|null
        this.gpuQuery=null;this.gpuQueryPending=false;this.lastGpuMs=null
        this.pass=new ParticlePass(this.gpu,this.seeds)
        return true
      }
    }catch{this.gpu=undefined;this.pass?.dispose();this.pass=null}
    this.gpu=undefined;this.pass?.dispose();this.pass=null;this.timerExt=null;this.gpuQuery=null;this.gpuQueryPending=false;this.lastGpuMs=null
    return false
  }
  private applyDiffWeights(surfaceWeights?:Float32Array,tubeWeights?:Float32Array){
    if(!this.model)return
    setDiffWeightAttribute(this.skin.geometry,Math.floor(this.model.positions.length/3),surfaceWeights)
    setDiffWeightAttribute(this.link.geometry,Math.floor(this.model.tube.vertices.length/3),tubeWeights)
  }
  private setShaderDiffFade(fade:number){
    const clamped=clamp(Number.isFinite(fade)?fade:1,0,1)
    this.skin.material.uniforms.uDiffFade.value=clamped
    this.link.material.uniforms.uDiffFade.value=clamped
    const wireMat=this.wire.material as MeshBasicMaterial
    if(wireMat.userData?.uDiffFade)wireMat.userData.uDiffFade.value=clamped
    const diffActive=this.transitionMode==='local-diff'&&clamped<.999
    this.skin.material.transparent=this.skin.material.uniforms.alpha.value<1||diffActive
    this.skin.material.depthWrite=diffActive?true:!this.skin.material.transparent
    this.link.material.transparent=this.link.material.uniforms.alpha.value<1||diffActive
    this.link.material.depthWrite=diffActive?true:!this.link.material.transparent
    wireMat.transparent=true
  }
  private bindModelGeometry(model:Geometry,surfaceWeights?:Float32Array,tubeWeights?:Float32Array){
    const {positions,faces,normals,ao,field,tube}=model
    this.skin.geometry.dispose();this.link.geometry.dispose();this.highlight.geometry.dispose()
    this.skin.geometry=geometry(positions,normals,faces);this.wire.geometry=this.skin.geometry
    this.skin.geometry.setAttribute('ao',new BufferAttribute(ao,2))
    this.skin.geometry.setAttribute('field',new BufferAttribute(field,2))
    setDiffWeightAttribute(this.skin.geometry,Math.floor(positions.length/3),surfaceWeights)
    this.link.geometry=geometry(tube.vertices,tube.normals,tube.faces)
    this.link.geometry.setAttribute('ao',new BufferAttribute(tube.ao,2))
    this.link.geometry.setAttribute('field',new BufferAttribute(tube.field,2))
    this.link.geometry.setAttribute('colorway',new BufferAttribute(new Float32Array(tube.group.length*3),3))
    setDiffWeightAttribute(this.link.geometry,Math.floor(tube.vertices.length/3),tubeWeights)
    this.highlight.geometry=new BufferGeometry();this.highlight.geometry.setAttribute('position',this.skin.geometry.getAttribute('position'))
    for(const geo of [this.skin.geometry,this.link.geometry]){
      for(const name of ['position','normal','ao','field','colorway','aDiffWeight']){
        const attr=geo.getAttribute(name)
        if(attr)attr.needsUpdate=true
      }
      if(geo.index)geo.index.needsUpdate=true
    }
    const hPos=this.highlight.geometry.getAttribute('position')
    if(hPos)hPos.needsUpdate=true
  }
  private bindAndApplyModel(model:Geometry,surfaceWeights?:Float32Array,tubeWeights?:Float32Array){
    this.model=model;this.path=undefined;this.angle=0
    this.bindModelGeometry(model,surfaceWeights,tubeWeights)
    const old=this.band;this.band=-2;this.select(old);this.setLook(this.look,true)
  }
  private restoreWebGL(){
    this.pass?.dispose();this.pass=null
    this.gpu?.dispose();this.gpu=undefined
    this.gpuQuery=null;this.gpuQueryPending=false;this.timerExt=null;this.lastGpuMs=null
    if(!this.createRenderer()){this.fallback();return}
    this.skin.material=recreate(this.skin.material,false)
    this.link.material=recreate(this.link.material,true)
    ;(this.wire.material as MeshBasicMaterial).dispose()
    this.wire.material=wireMaterial()
    ;(this.highlight.material as MeshBasicMaterial).dispose()
    this.highlight.material=new MeshBasicMaterial({color:0xffc55d,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,side:DoubleSide})
    if(this.model){
      const isDiffDissolve=this.transitionMode==='local-diff'&&Boolean(this.pendingModel)
      const sw=this.transitionMode==='local-diff'?(isDiffDissolve?this.diffPrevWeights:this.diffNextWeights):undefined
      const tw=this.transitionMode==='local-diff'?(isDiffDissolve?this.diffPrevTubeWeights:this.diffNextTubeWeights):undefined
      this.bindModelGeometry(this.model,sw,tw)
    }
    if(this.phase!=='idle'&&this.transitionMode!=='layout-morph'&&this.fromField&&this.toField)(this.pass as ParticlePass|null)?.setFields(this.fromField,this.toField)
    this.cpu=false
    this.host.replaceChildren(this.canvas)
    this.width=0;this.height=0;this.lastZoom=-1
    const savedBand=this.band;this.band=-2;this.select(savedBand)
    this.setLook(this.look,true)
    this.reportMetrics(true)
    this.invalidate()
  }
  dispose(){
    this.abort.abort();this.resize.disconnect();this.intersection.disconnect();cancelAnimationFrame(this.frame);clearTimeout(this.busyTimer)
    this.cameraListeners.clear()
    this.pass?.dispose();this.pass=null
    if(this.gpu&&this.gpuQuery){
      try{const gl=this.gpu.getContext() as WebGL2RenderingContext;if(!gl.isContextLost())gl.deleteQuery(this.gpuQuery)}catch{}
    }
    this.gpuQuery=null;this.gpuQueryPending=false;this.timerExt=null
    this.skin.geometry.dispose();this.link.geometry.dispose();this.highlight.geometry.dispose()
    this.skin.material.dispose();this.link.material.dispose();this.wire.material.dispose();this.highlight.material.dispose()
    this.gpu?.dispose();this.gpu?.forceContextLoss();this.cachedField=null;this.host.replaceChildren()
  }
  private fallback(){
    this.cpu=true
    this.lastGpuMs=null
    this.host.replaceChildren(this.soft)
    this.width=0;this.height=0;this.lastZoom=-1
    this.reportMetrics(true)
    this.invalidate()
  }
  private visibility=()=>{
    if(!this.active||document.hidden){cancelAnimationFrame(this.frame);this.frame=this.last=0}
    else this.invalidate()
  }
  private invalidate(){if(!this.frame&&this.active&&!document.hidden)this.frame=requestAnimationFrame(this.paint)}
  private fast(){
    if(this.cpu||this.lastFrameMs>16||(this.model&&this.model.faces.length>180000)){
      this.quick=true;clearTimeout(this.busyTimer);this.busyTimer=window.setTimeout(()=>{this.quick=false;this.invalidate()},155)
    }
    this.invalidate()
  }
  private scale(z:number){if(Number.isFinite(z))this.zoom=clamp(this.zoom*z,.15,16)}
  private rotate(x:number,y:number){
    if(!Number.isFinite(x)||!Number.isFinite(y))return
    const maxAbs=Math.max(Math.abs(x),Math.abs(y))
    if(maxAbs<=0)return
    const sx=x/maxAbs,sy=y/maxAbs
    const unitLen=Math.hypot(sx,sy)
    if(!Number.isFinite(unitLen)||unitLen<=0)return
    const angle=Math.min(Math.PI*2,maxAbs*unitLen)
    if(!Number.isFinite(angle)||angle<=0)return
    this.rotation.multiply(new Quaternion().setFromAxisAngle(new Vector3(-sy/unitLen,-sx/unitLen,0),angle)).normalize()
  }
  private activeQuaternion(){
    return this.ride.on&&this.path?this.lens.quaternion:this.rotation
  }
  getCameraQuaternion():CameraQuaternion{
    const q=this.activeQuaternion()
    return[q.x,q.y,q.z,q.w]
  }
  onCameraChange(cb:(q:CameraQuaternion)=>void):()=>void{
    this.cameraListeners.add(cb)
    return()=>{this.cameraListeners.delete(cb)}
  }
  private emitCameraChange(){
    const q=this.activeQuaternion()
    const [lx,ly,lz,lw]=this.lastEmittedQuat
    if(Math.abs(q.x-lx)<=1e-6&&Math.abs(q.y-ly)<=1e-6&&Math.abs(q.z-lz)<=1e-6&&Math.abs(q.w-lw)<=1e-6)return
    const next:CameraQuaternion=[q.x,q.y,q.z,q.w]
    this.lastEmittedQuat=next
    for(const cb of this.cameraListeners){
      try{cb(next)}catch{}
    }
  }
  private cancelFitInterpToEnd(){
    if(!this.fitInterp)return
    this.mid.copy(this.toMid)
    this.radius=this.toRadius
    this.fitInterp=false
  }
  private cancelRotInterp(){
    this.rotInterp=false
    this.rotInterpT=0
  }
  private updateRotInterp(dt:number){
    if(!this.rotInterp)return
    this.rotInterpT=Math.min(1,this.rotInterpT+dt/ROT_INTERP_SECONDS)
    const e=this.smootherstep(this.rotInterpT)
    this.rotation.slerpQuaternions(this.fromRot,this.toRot,e)
    this.pan.copy(this.rotFromPan).multiplyScalar(1-e)
    const lz0=Math.log(Math.max(this.rotFromZoom,1e-4))
    this.zoom=Math.exp(lz0*(1-e))
    if(this.rotInterpT>=1){
      this.rotation.copy(this.toRot)
      this.pan.set(0,0)
      this.zoom=1
      this.rotInterp=false
      this.rotInterpT=0
    }
  }
  alignAxis(axis:AxisKey){
    this.cancelFitInterpToEnd()
    this.spin=false
    if(this.ride.on){
      this.ride=still
      this.path=undefined
      this.angle=0
    }
    const target=axisTargetQuaternion(axis)
    if(this.prefersReducedMotion()){
      this.cancelRotInterp()
      this.rotation.copy(target)
      this.pan.set(0,0)
      this.zoom=1
      this.emitCameraChange()
      this.invalidate()
      return
    }
    if(Math.abs(this.rotation.dot(target))>1-1e-6&&this.pan.lengthSq()<1e-8&&Math.abs(this.zoom-1)<1e-6){
      this.cancelRotInterp()
      this.rotation.copy(target)
      this.pan.set(0,0)
      this.zoom=1
      this.emitCameraChange()
      this.invalidate()
      return
    }
    this.fromRot.copy(this.rotation)
    this.toRot.copy(target)
    if(this.fromRot.dot(this.toRot)<0){
      this.toRot.set(-this.toRot.x,-this.toRot.y,-this.toRot.z,-this.toRot.w)
    }
    this.rotFromPan.copy(this.pan)
    this.rotFromZoom=this.zoom
    this.rotInterpT=0
    this.rotInterp=true
    this.startClockIfIdle()
    this.invalidate()
  }
  orbitBy(dxScreenPx:number,dyScreenPx:number,refSizePx=96){
    if(!Number.isFinite(dxScreenPx)||!Number.isFinite(dyScreenPx))return
    const safeRef=Number.isFinite(refSizePx)&&refSizePx>0?refSizePx:96
    const scale=Math.max(1,safeRef)
    const rx=clamp((dxScreenPx*4)/scale,-Math.PI*2,Math.PI*2)
    const ry=clamp((dyScreenPx*4)/scale,-Math.PI*2,Math.PI*2)
    if(rx===0&&ry===0)return
    this.cancelFitInterpToEnd()
    this.cancelRotInterp()
    this.spin=false
    if(this.ride.on){
      this.ride=still
      this.path=undefined
      this.angle=0
    }
    this.rotate(rx,ry)
    this.emitCameraChange()
    this.invalidate()
  }
  renderSync(){
    if(!this.model)return false
    const w=this.host.clientWidth,h=this.host.clientHeight
    if(!w||!h)return false
    const dpr=typeof devicePixelRatio==='number'?devicePixelRatio:1
    const baseCap=Math.min(this.cpu?1:2,dpr,Math.sqrt((this.cpu?1600000:8200000)/Math.max(1,w*h)))
    const ratio=this.quick?Math.min(baseCap,this.lastFrameMs>32?.6:this.lastFrameMs>16?.75:.8):baseCap
    this.lastDpr=ratio
    try{
      this.draw(Math.max(1,Math.round(w*ratio)),Math.max(1,Math.round(h*ratio)))
      this.emitCameraChange()
      return true
    }catch(e){
      if(!this.cpu){
        this.fallback()
        try{
          this.draw(Math.max(1,Math.round(w*Math.min(1,dpr))),Math.max(1,Math.round(h*Math.min(1,dpr))))
          this.emitCameraChange()
          return true
        }catch(e2){
          this.error(String(e2))
          return false
        }
      }
      this.error(String(e))
      return false
    }
  }
  private move=(e:PointerEvent)=>{
    const start=this.touched.get(e.pointerId)
    if(!start||this.ride.on)return
    this.cancelRotInterp()
    const end=v2(e),diff=end.clone().sub(start)
    const scale=Math.max(1,Math.min(this.host.clientHeight,this.host.clientWidth))
    let rotated=false
    if(this.touched.size===2){
      for(const [id,p] of this.touched)if(id!==e.pointerId){const before=p.distanceTo(start);if(before>1)this.scale(p.distanceTo(end)/before)}
      this.pan.addScaledVector(diff,.5/scale)
    }else if(e.buttons&4||e.shiftKey)this.pan.addScaledVector(diff,1/scale)
    else if(e.buttons&2)this.scale(Math.exp(-diff.y*.008))
    else{this.rotate(diff.x*4/scale,diff.y*4/scale);rotated=true}
    if(rotated)this.emitCameraChange()
    this.touched.set(e.pointerId,end);this.fast()
  }
  action(cmd:ViewAction){
    if(cmd==='front'){this.alignAxis('negY');return}
    if(cmd==='right'){this.alignAxis('posX');return}
    if(cmd==='top'){this.alignAxis('posZ');return}
    if(cmd==='posX'||cmd==='negX'||cmd==='posY'||cmd==='negY'||cmd==='posZ'||cmd==='negZ'){this.alignAxis(cmd);return}
    this.cancelFitInterpToEnd()
    this.cancelRotInterp()
    if(cmd==='fit'||cmd==='reset'){this.pan.set(0,0);this.zoom=1;if(cmd==='reset'){this.rotation.copy(home());this.emitCameraChange()}}
    else if(cmd==='in'||cmd==='out')this.scale(cmd==='in'?1.2:1/1.2)
    else if(cmd==='left'||cmd==='turn'||cmd==='up'||cmd==='down'){
      this.rotate(cmd==='left'?-.18:cmd==='turn'?.18:0,cmd==='up'?-.18:cmd==='down'?.18:0)
      this.emitCameraChange()
    }
    this.invalidate()
  }
  private currentMeshAlpha():number{
    if(this.phase==='idle')return 1
    if(this.phase==='dissolving')return 1-this.smootherstep((this.dissolveProgress-.08)/.92)
    if(this.phase==='morphing')return this.pendingModel?1-this.smootherstep((this.dissolveProgress-.08)/.92):0
    return this.smootherstep(this.settleProgress/.9)
  }
  private currentParticleAlpha():number{
    if(this.phase==='idle')return 0
    if(this.phase==='dissolving'||this.phase==='morphing')return this.smootherstep(this.dissolveProgress/.15)
    return 1-this.smootherstep((this.settleProgress-.85)/.15)
  }
  private currentFlightParams():FlightParams{
    const p=this.activeProfile
    const invScale=1/Math.max(this.radius,.5)
    if(this.phase==='dissolving'){
      return{t:0,flightSeconds:p.flightSeconds,staggerSeconds:p.staggerSeconds,swirl:p.swirl,invScale,dissolveScatter:0,dissolve:this.dissolveProgress,settle:0}
    }
    if(this.phase==='morphing'){
      return{t:this.flightTime,flightSeconds:p.flightSeconds,staggerSeconds:p.staggerSeconds,swirl:p.swirl,invScale,dissolveScatter:0,dissolve:this.dissolveProgress,settle:0}
    }
    return{t:this.flightTime,flightSeconds:p.flightSeconds,staggerSeconds:p.staggerSeconds,swirl:p.swirl,invScale,dissolveScatter:0,dissolve:1,settle:this.settleProgress}
  }
  beginTransition(reason:TransitionReason){
    if(reason==='none'||reason==='layout-morph'||!this.model||!this.transitionsAllowed())return
    if(this.activeMorph)this.cancelTransition()
    if(this.phase==='idle'){
      this.transitionMode='global'
      this.diffPrevWeights=undefined
      this.diffPrevTubeWeights=undefined
      this.diffNextWeights=undefined
      this.diffNextTubeWeights=undefined
      this.fromField=this.sampleOrCachedField(this.model)
      this.toField=cloneField(this.fromField)
      this.dissolveProgress=0
      this.flightTime=0
      this.settleProgress=0
      this.pendingModel=undefined
    }else if(this.phase!=='dissolving'){
      if(this.fromField&&this.toField){
        captureFlightSnapshot(this.fromField,this.toField,this.seeds,this.currentFlightParams(),this.fromField)
        this.toField=cloneField(this.fromField)
      }else{
        this.fromField=this.sampleOrCachedField(this.model)
        this.toField=cloneField(this.fromField)
      }
      if(this.phase==='settling'){
        this.dissolveProgress=clamp(1-this.settleProgress*.9,.08,1)
        this.pendingModel=undefined
      }else if(this.pendingModel){
        if(this.dissolveProgress>=1&&this.pendingModel!==this.model)this.bindAndApplyModel(this.pendingModel)
        this.pendingModel=undefined
      }
      this.flightTime=0
      this.settleProgress=0
    }
    this.activeProfile=transitionProfileFor(reason,this.transitionTiming())
    this.cpuPicks=selectStratifiedIndices(this.toField!,this.seeds,PARTICLE_BUDGET_CPU)
    this.pass?.setFields(this.fromField!,this.toField!)
    this.phase='dissolving'
    this.reason=reason
    this.seq++
    this.pendingSeq=true
    this.syncDataset()
    this.startClockIfIdle()
    this.invalidate()
  }
  previewTransition(){
    if(!this.model||!this.transitionsAllowed())return
    if(this.activeMorph)this.cancelTransition()
    this.transitionMode='global'
    this.diffPrevWeights=undefined
    this.diffPrevTubeWeights=undefined
    this.diffNextWeights=undefined
    this.diffNextTubeWeights=undefined
    this.applyDiffWeights()
    this.setShaderDiffFade(1)
    const targetModel=this.pendingModel??this.model
    const nextTo=this.sampleOrCachedField(targetModel)
    if(this.phase==='idle'||!this.fromField||!this.toField){
      this.fromField=permuteParticleField(nextTo)
      this.dissolveProgress=0
      this.pendingModel=targetModel
    }else{
      captureFlightSnapshot(this.fromField,this.toField,this.seeds,this.currentFlightParams(),this.fromField)
      if(this.phase==='settling'){
        this.dissolveProgress=clamp(1-this.settleProgress*.9,.08,1)
      }
      this.pendingModel=this.dissolveProgress<1?targetModel:undefined
    }
    this.toField=nextTo
    this.flightTime=0
    this.settleProgress=0
    this.fitInterp=false
    this.cpuPicks=selectStratifiedIndices(this.toField,this.seeds,PARTICLE_BUDGET_CPU)
    this.activeProfile=transitionProfileFor('knot-switch',this.transitionTiming())
    this.pass?.setFields(this.fromField,this.toField)
    this.phase='morphing'
    this.reason='knot-switch'
    this.seq++
    this.pendingSeq=false
    this.syncDataset()
    this.startClockIfIdle()
    this.invalidate()
  }
  cancelTransition(){
    if(this.phase==='idle'&&!this.activeMorph&&this.transitionMode==='global')return
    if(this.activeMorph){
      const finalGeom=buildMorphFinalGeometry(this.activeMorph)
      this.activeMorph=null
      this.morphElapsed=0
      this.morphSampledT=0
      this.bindAndApplyModel(finalGeom)
      const {mid,radius}=modelBounds(finalGeom)
      if(this.fitInterp){
        this.mid.copy(this.toMid)
        this.radius=this.toRadius
        this.pan.copy(this.toPan)
        this.zoom=this.toZoom
        this.fitInterp=false
      }else{
        this.mid.copy(mid)
        this.radius=radius
      }
    }else if(this.pendingModel){
      if(this.pendingModel!==this.model)this.bindAndApplyModel(this.pendingModel)
      this.pendingModel=undefined
    }
    if(this.fitInterp){
      this.mid.copy(this.toMid)
      this.radius=this.toRadius
      this.pan.copy(this.toPan)
      this.zoom=this.toZoom
      this.fitInterp=false
    }
    this.diffPrevWeights=undefined
    this.diffPrevTubeWeights=undefined
    this.diffNextWeights=undefined
    this.diffNextTubeWeights=undefined
    this.transitionMode='global'
    this.applyDiffWeights()
    this.setShaderDiffFade(1)
    this.phase='idle'
    this.reason='none'
    this.activeProfile=transitionProfileFor('none')
    this.dissolveProgress=0
    this.flightTime=0
    this.settleProgress=0
    this.pendingSeq=false
    this.syncDataset()
    this.invalidate()
  }
  setMorph(morph:LayoutMorphData,fit:boolean){
    if(!morph||!morph.keyframes||morph.keyframes.length===0)return
    const hadPrevModel=Boolean(this.model)
    this.pendingModel=undefined
    this.fromField=undefined
    this.toField=undefined
    this.diffPrevWeights=undefined
    this.diffPrevTubeWeights=undefined
    this.diffNextWeights=undefined
    this.diffNextTubeWeights=undefined
    this.pendingSeq=false
    this.activeProfile=transitionProfileFor('none')
    this.dissolveProgress=0
    this.flightTime=0
    this.settleProgress=0

    const finalGeom=buildMorphFinalGeometry(morph)
    const {mid:nextMid,radius:nextRadius}=modelBounds(finalGeom)
    const allow=this.transitionsAllowed()
    if(!allow){
      this.activeMorph=null
      this.morphElapsed=0
      this.morphSampledT=0
      this.fitInterp=false
      this.phase='idle'
      this.reason='none'
      this.transitionMode='global'
      this.bindAndApplyModel(finalGeom)
      this.setShaderDiffFade(1)
      this.mid.copy(nextMid);this.radius=nextRadius
      if(fit)this.action('fit')
      this.syncDataset()
      if(!hadPrevModel)this.renderSync()
      this.invalidate()
      return
    }

    const base=morph.base
    const kf0=morph.keyframes[0]
    this.morphPosBuf=ensureFloat32Buf(this.morphPosBuf,base.positions.length)
    this.morphNormBuf=ensureFloat32Buf(this.morphNormBuf,base.normals.length)
    this.morphAoBuf=ensureFloat32Buf(this.morphAoBuf,base.ao.length)
    this.morphFieldBuf=ensureFloat32Buf(this.morphFieldBuf,base.field.length)
    this.morphTubePosBuf=ensureFloat32Buf(this.morphTubePosBuf,base.tube.vertices.length)
    this.morphTubeNormBuf=ensureFloat32Buf(this.morphTubeNormBuf,base.tube.normals.length)
    this.morphTubeAoBuf=ensureFloat32Buf(this.morphTubeAoBuf,base.tube.ao.length)
    this.morphTubeFieldBuf=ensureFloat32Buf(this.morphTubeFieldBuf,base.tube.field.length)

    this.morphPosBuf.set(kf0.positions)
    this.morphNormBuf.set(kf0.normals)
    this.morphAoBuf.set(base.ao)
    this.morphFieldBuf.set(base.field)
    this.morphTubePosBuf.set(kf0.tubeVertices)
    this.morphTubeNormBuf.set(kf0.tubeNormals)
    this.morphTubeAoBuf.set(base.tube.ao)
    this.morphTubeFieldBuf.set(base.tube.field)

    const morphModel:Geometry={
      ...base,
      positions:this.morphPosBuf,
      normals:this.morphNormBuf,
      ao:this.morphAoBuf,
      field:this.morphFieldBuf,
      boundingRadius:kf0.boundingRadius,
      tube:{
        ...base.tube,
        vertices:this.morphTubePosBuf,
        normals:this.morphTubeNormBuf,
        ao:this.morphTubeAoBuf,
        field:this.morphTubeFieldBuf,
      },
    }

    this.fromMid.copy(this.mid);this.fromRadius=this.radius
    this.fromPan.copy(this.pan);this.fromZoom=this.zoom
    this.toMid.copy(nextMid);this.toRadius=nextRadius
    if(fit){
      this.toPan.set(0,0);this.toZoom=1
    }else{
      this.toPan.copy(this.pan);this.toZoom=this.zoom
    }
    this.fitInterp=hadPrevModel

    this.activeMorph=morph
    this.morphElapsed=0
    this.morphSampledT=0
    this.phase='morphing'
    this.reason='layout-morph'
    this.transitionMode='layout-morph'
    this.seq++
    this.bindAndApplyModel(morphModel)
    this.setShaderDiffFade(1)
    if(!this.fitInterp){
      this.mid.set(kf0.mid[0],kf0.mid[1],kf0.mid[2])
      this.radius=kf0.boundingRadius+base.radius*1.4
      this.pan.copy(this.toPan);this.zoom=this.toZoom
    }
    this.syncDataset()
    this.startClockIfIdle()
    this.invalidate()
  }
  setModel(model:Geometry,fit:boolean,reason:TransitionReason='none',diffMeta?:SetModelDiffMeta){
    const hadModel=Boolean(this.model)
    if(this.activeMorph)this.cancelTransition()
    if(this.model===model&&!this.pendingModel){
      if(this.phase!=='idle')this.cancelTransition()
      if(fit)this.action('fit')
      return
    }
    const {mid:nextMid,radius:nextRadius}=modelBounds(model)
    const allow=this.transitionsAllowed()
    if(reason==='none'||!allow){
      if(this.phase==='idle'||!allow){
        if(this.phase!=='idle'){
          this.phase='idle';this.reason='none';this.activeProfile=transitionProfileFor('none')
          this.dissolveProgress=0;this.flightTime=0;this.settleProgress=0
          this.pendingSeq=false;this.pendingModel=undefined;this.fitInterp=false
        }
        this.diffPrevWeights=undefined
        this.diffPrevTubeWeights=undefined
        this.diffNextWeights=undefined
        this.diffNextTubeWeights=undefined
        this.transitionMode='global'
        this.bindAndApplyModel(model)
        this.setShaderDiffFade(1)
        this.syncDataset()
        this.mid.copy(nextMid);this.radius=nextRadius
        if(fit)this.action('fit')
        if(!hadModel)this.renderSync()
        this.invalidate()
        return
      }
      this.diffPrevWeights=undefined
      this.diffPrevTubeWeights=undefined
      this.diffNextWeights=undefined
      this.diffNextTubeWeights=undefined
      this.transitionMode='global'
      this.applyDiffWeights()
      this.setShaderDiffFade(1)
      this.toField=this.sampleOrCachedField(model)
      this.cpuPicks=selectStratifiedIndices(this.toField,this.seeds,PARTICLE_BUDGET_CPU)
      if(this.fromField)this.pass?.setFields(this.fromField,this.toField)
      if(this.pendingModel!==undefined){
        this.pendingModel=model
      }else{
        this.bindAndApplyModel(model)
      }
      if(fit){
        if(this.fitInterp){this.toMid.copy(nextMid);this.toRadius=nextRadius;this.toPan.set(0,0);this.toZoom=1}
        else{this.mid.copy(nextMid);this.radius=nextRadius;this.action('fit')}
      }else if(!this.fitInterp){
        this.mid.copy(nextMid);this.radius=nextRadius
      }else{
        this.toMid.copy(nextMid);this.toRadius=nextRadius
      }
      this.syncDataset()
      this.invalidate()
      return
    }

    let useLocalDiff=false
    let resolvedDiff:BraidEditDiff|undefined
    if(reason==='braid-edit'&&this.model&&this.model!==model){
      resolvedDiff=diffMeta?.diff??computeBraidEditDiff(
        diffMeta?.prevSurface??this.model.surfaceInfo,
        diffMeta?.nextSurface??model.surfaceInfo,
        false,
      )
      if(resolvedDiff.mode==='local-diff'){
        useLocalDiff=true
      }
    }

    if(useLocalDiff&&resolvedDiff&&this.model){
      const prevW=computeDiffVertexWeights(this.model,resolvedDiff.changedBands,resolvedDiff.totalBands)
      const nextW=computeDiffVertexWeights(model,resolvedDiff.changedBands,resolvedDiff.totalBands)
      this.transitionMode='local-diff'
      this.diffPrevWeights=prevW.surfaceWeights
      this.diffPrevTubeWeights=prevW.tubeWeights
      this.diffNextWeights=nextW.surfaceWeights
      this.diffNextTubeWeights=nextW.tubeWeights

      const nextTo=sampleDiffKnotField(model,this.look,PARTICLE_BUDGET_GPU,this.seeds,nextW.surfaceWeights)
      if(this.phase==='dissolving'){
        if(!this.fromField||this.dissolveProgress<.35){
          this.fromField=sampleDiffKnotField(this.model,this.look,PARTICLE_BUDGET_GPU,this.seeds,prevW.surfaceWeights)
        }
        this.toField=nextTo
        if(this.dissolveProgress<1){
          this.pendingModel=model
          this.applyDiffWeights(prevW.surfaceWeights,prevW.tubeWeights)
        }else{
          this.pendingModel=undefined
          this.bindAndApplyModel(model,nextW.surfaceWeights,nextW.tubeWeights)
        }
      }else if(this.phase==='idle'||!this.fromField||!this.toField){
        this.fromField=sampleDiffKnotField(this.model,this.look,PARTICLE_BUDGET_GPU,this.seeds,prevW.surfaceWeights)
        this.toField=nextTo
        this.dissolveProgress=0
        this.pendingModel=model
        this.applyDiffWeights(prevW.surfaceWeights,prevW.tubeWeights)
      }else{
        captureFlightSnapshot(this.fromField,this.toField,this.seeds,this.currentFlightParams(),this.fromField)
        this.toField=nextTo
        if(this.pendingModel){
          this.pendingModel=model
          this.applyDiffWeights(prevW.surfaceWeights,prevW.tubeWeights)
        }else if(this.phase==='settling'&&this.settleProgress>.001){
          this.pendingModel=model
          this.dissolveProgress=clamp(1-this.settleProgress*.9,.08,1)
          this.applyDiffWeights(prevW.surfaceWeights,prevW.tubeWeights)
        }else{
          this.pendingModel=undefined
          this.bindAndApplyModel(model,nextW.surfaceWeights,nextW.tubeWeights)
          this.dissolveProgress=1
        }
      }

      this.flightTime=0
      this.settleProgress=0
      this.cpuPicks=selectStratifiedIndices(this.toField,this.seeds,PARTICLE_BUDGET_CPU)

      this.fromMid.copy(this.mid);this.fromRadius=this.radius
      this.fromPan.copy(this.pan);this.fromZoom=this.zoom
      this.toMid.copy(nextMid);this.toRadius=nextRadius
      if(fit){
        this.toPan.set(0,0);this.toZoom=1
      }else{
        this.toPan.copy(this.pan);this.toZoom=this.zoom
      }
      this.fitInterp=Boolean(this.model)
      if(!this.fitInterp){
        this.mid.copy(nextMid);this.radius=nextRadius
        this.pan.copy(this.toPan);this.zoom=this.toZoom
      }

      this.activeProfile=transitionProfileFor(reason,this.transitionTiming())
      this.pass?.setFields(this.fromField,this.toField)
      this.phase='morphing'
      this.reason=reason
      if(!this.pendingSeq)this.seq++
      this.pendingSeq=false
      this.syncDataset()
      this.startClockIfIdle()
      this.invalidate()
      return
    }

    this.diffPrevWeights=undefined
    this.diffPrevTubeWeights=undefined
    this.diffNextWeights=undefined
    this.diffNextTubeWeights=undefined
    this.transitionMode='global'
    this.applyDiffWeights()
    this.setShaderDiffFade(1)

    const nextTo=this.sampleOrCachedField(model)
    if(this.phase==='dissolving'){
      if(!this.fromField)this.fromField=this.model?this.sampleOrCachedField(this.model):cloneField(nextTo)
      this.toField=nextTo
      if(this.dissolveProgress<1){
        this.pendingModel=model
      }else{
        this.pendingModel=undefined
        this.bindAndApplyModel(model)
      }
    }else if(this.phase==='idle'||!this.fromField||!this.toField){
      this.fromField=this.model
        ?this.sampleOrCachedField(this.model)
        :cloneField(nextTo)
      this.toField=nextTo
      this.dissolveProgress=this.model?0:1
      if(this.model){
        this.pendingModel=model
      }else{
        this.pendingModel=undefined
        this.bindAndApplyModel(model)
      }
    }else{
      captureFlightSnapshot(this.fromField,this.toField,this.seeds,this.currentFlightParams(),this.fromField)
      this.toField=nextTo
      if(this.pendingModel){
        this.pendingModel=model
      }else if(this.phase==='settling'&&this.settleProgress>.001){
        this.pendingModel=model
        this.dissolveProgress=clamp(1-this.settleProgress*.9,.08,1)
      }else{
        this.pendingModel=undefined
        this.bindAndApplyModel(model)
        this.dissolveProgress=1
      }
    }

    this.flightTime=0
    this.settleProgress=0
    this.cpuPicks=selectStratifiedIndices(this.toField,this.seeds,PARTICLE_BUDGET_CPU)

    this.fromMid.copy(this.mid);this.fromRadius=this.radius
    this.fromPan.copy(this.pan);this.fromZoom=this.zoom
    this.toMid.copy(nextMid);this.toRadius=nextRadius
    if(fit){
      this.toPan.set(0,0);this.toZoom=1
    }else{
      this.toPan.copy(this.pan);this.toZoom=this.zoom
    }
    this.fitInterp=Boolean(this.model)
    if(!this.fitInterp){
      this.mid.copy(nextMid);this.radius=nextRadius
      this.pan.copy(this.toPan);this.zoom=this.toZoom
    }

    this.activeProfile=transitionProfileFor(reason,this.transitionTiming())
    this.pass?.setFields(this.fromField,this.toField)
    this.phase='morphing'
    this.reason=reason
    if(!this.pendingSeq)this.seq++
    this.pendingSeq=false
    this.syncDataset()
    this.startClockIfIdle()
    this.invalidate()
  }
  select(k:number){
    if(k>=0&&this.pendingModel){
      this.bindAndApplyModel(this.pendingModel)
      this.pendingModel=undefined
    }
    if(!this.model||this.band===k)return
    this.band=k;this.highlight.visible=k>=0&&this.look.surface
    if(k>=0){
      const f=this.model.owner,first=f.indexOf(k),last=f.lastIndexOf(k)
      this.highlight.geometry.setIndex(this.skin.geometry.index)
      this.highlight.geometry.setDrawRange(Math.max(0,first*3),first<0?0:(last-first+1)*3)
    }
    this.invalidate()
  }
  setLook(look:Look,newMesh=false){
    const prev=this.look
    const recolor=newMesh||look.edge!==prev.edge
    const fieldVisualChanged=
      look.front!==prev.front||
      look.back!==prev.back||
      look.edge!==prev.edge||
      look.ground!==prev.ground||
      look.surface!==prev.surface||
      look.boundary!==prev.boundary||
      look.wire!==prev.wire||
      look.twoSided!==prev.twoSided||
      look.colors!==prev.colors
    const timingChanged=
      look.transitions!==prev.transitions||
      look.dissolveSpeed!==prev.dissolveSpeed||
      look.flightSpeed!==prev.flightSpeed||
      look.settleSpeed!==prev.settleSpeed
    if(fieldVisualChanged)this.cachedField=null
    this.look=look
    if(!newMesh&&this.phase!=='idle'){
      if(!look.transitions){
        this.cancelTransition()
      }else if(timingChanged){
        const oldP=this.activeProfile
        const newP=transitionProfileFor(this.reason,this.transitionTiming())
        const oldFlightSpan=oldP.staggerSeconds+oldP.flightSeconds*1.18
        const newFlightSpan=newP.staggerSeconds+newP.flightSeconds*1.18
        if(oldFlightSpan>1e-6&&newFlightSpan>1e-6){
          this.flightTime=this.flightTime*(newFlightSpan/oldFlightSpan)
        }
        this.activeProfile=newP
      }
    }
    if(!newMesh&&this.phase!=='idle'&&this.transitionMode!=='layout-morph'&&fieldVisualChanged){
      const targetModel=this.pendingModel??this.model
      if(targetModel&&this.fromField){
        if(this.transitionMode==='local-diff'){
          const isDissolving=Boolean(this.pendingModel)
          const nextW=this.diffNextWeights
          const prevW=this.diffPrevWeights
          if(this.model&&prevW&&isDissolving){
            this.fromField=sampleDiffKnotField(this.model,this.look,PARTICLE_BUDGET_GPU,this.seeds,prevW)
          }
          this.toField=nextW
            ?sampleDiffKnotField(targetModel,this.look,PARTICLE_BUDGET_GPU,this.seeds,nextW)
            :this.sampleOrCachedField(targetModel)
        }else{
          this.toField=this.sampleOrCachedField(targetModel)
        }
        this.cpuPicks=selectStratifiedIndices(this.toField,this.seeds,PARTICLE_BUDGET_CPU)
        this.pass?.setFields(this.fromField,this.toField)
      }
    }
    if(!this.model)return
    const {radius,tube}=this.model
    apply(this.skin.material,look,radius);apply(this.link.material,look,radius)
    this.link.visible=look.boundary;this.skin.visible=look.surface;this.wire.visible=look.wire;this.highlight.visible=this.band>=0&&look.surface
    this.wire.material.color.set(new Color(look.ground).getHSL({h:0,s:0,l:0}).l>.35?'#13212b':'#eef7ff')
    this.wire.material.opacity=look.surface?.36:.8
    if(recolor){
      const colors=[look.edge,...tint].map(hex=>new Color(hex))
      const attr=this.link.geometry.getAttribute('colorway')
      for(let k=0;k<tube.group.length;k++)colors[tube.group[k]%colors.length].toArray(attr.array,k*3)
      attr.needsUpdate=true
    }
    this.invalidate()
  }
  playback(ride:Ride,spin:boolean){
    const wasRide=this.ride.on
    if(ride.restart!==this.ride.restart||ride.track!==this.ride.track||ride.on!==this.ride.on){this.path=undefined;this.angle=0}
    if(ride.on||spin)this.cancelRotInterp()
    this.ride=ride;this.spin=spin;this.last=0
    if(wasRide&&!ride.on)this.emitCameraChange()
    this.invalidate()
  }
  private camera(w:number,h:number){
    const aspect=w/h,r=this.radius,look=this.look
    if(this.ride.on&&this.model){
      if(!this.path){
        const {loops,positions}=this.model,loop=loops[this.ride.track]??loops[0]
        if(loop&&loop.length>=2){
          this.path=new CatmullRomCurve3(Array.from(loop,i=>new Vector3().fromArray(positions,i*3)),true)
          this.path.arcLengthDivisions=clamp(loop.length*2,200,12000)
          this.path.updateArcLengths()
        }
      }
      if(this.path){
        const path=this.path,t=this.angle,d=Math.min(.08,.3/Math.max(1e-4,path.getLength()))
        const here=path.getPointAt(t),ahead=path.getPointAt((t+d)%1),behind=path.getPointAt((t+1-d)%1)
        const normal=here.clone().sub(this.mid).normalize(),axis=ahead.clone().sub(behind).normalize()
        normal.addScaledVector(axis,-normal.dot(axis))
        if(normal.lengthSq()<.0001){normal.set(0,0,1);if(Math.abs(axis.z)>.9)normal.set(1,0,0)}
        normal.normalize().applyAxisAngle(axis,this.ride.roll*Math.PI/180)
        const cam=this.lens;cam.aspect=aspect;cam.fov=72;cam.near=.001;cam.far=r*12;cam.zoom=1
        cam.up.copy(normal);cam.position.copy(behind).addScaledVector(normal,Math.max(.08,this.model.radius*5)*this.ride.offset)
        cam.lookAt(ahead);cam.updateProjectionMatrix();cam.updateMatrixWorld();return cam
      }
    }
    const size=r*1.18/this.zoom,x=size*Math.max(1,aspect),y=size*Math.max(1,1/aspect)
    const lens=this.lens,ortho=this.ortho
    const dist=look.projection?r*1.23/(Math.tan(look.focal*Math.PI/360)*Math.min(1,aspect)):r*5
    const cam=look.projection?lens:ortho
    lens.fov=look.focal;lens.aspect=aspect;lens.zoom=this.zoom
    ortho.left=-x;ortho.right=x;ortho.top=y;ortho.bottom=-y
    cam.near=Math.max(.001,dist-r*2);cam.far=dist+2*r
    cam.quaternion.copy(this.rotation)
    cam.position.set(-2*size*this.pan.x,2*size*this.pan.y,dist).applyQuaternion(this.rotation).add(this.mid)
    cam.updateProjectionMatrix();cam.updateMatrixWorld();return cam
  }
  private pollGpuTimer(gl:WebGL2RenderingContext){
    if(!this.timerExt||!this.gpuQuery||!this.gpuQueryPending)return
    try{
      if(gl.isContextLost()){this.gpuQuery=null;this.gpuQueryPending=false;this.lastGpuMs=null;return}
      const available=gl.getQueryParameter(this.gpuQuery,gl.QUERY_RESULT_AVAILABLE)
      const disjoint=gl.getParameter(this.timerExt.GPU_DISJOINT_EXT)
      if(disjoint){
        gl.deleteQuery(this.gpuQuery);this.gpuQuery=null;this.gpuQueryPending=false;this.lastGpuMs=null
      }else if(available){
        const ns=gl.getQueryParameter(this.gpuQuery,gl.QUERY_RESULT) as number
        this.lastGpuMs=typeof ns==='number'&&Number.isFinite(ns)?ns/1e6:null
        this.gpuQueryPending=false
      }
    }catch{
      this.gpuQuery=null;this.gpuQueryPending=false;this.lastGpuMs=null
    }
  }
  private activeVertices(){
    if(!this.model)return 0
    return ((this.look.surface||this.look.wire)?this.model.positions.length/3:0)+(this.look.boundary?this.model.tube.vertices.length/3:0)
  }
  private reportMetrics(force=false){
    const backend:RenderMetrics['backend']=this.cpu?'CPU':'WebGL 2'
    const zoom=Math.round(100*this.zoom)
    const now=performance.now()
    if(!force&&this.lastZoom===zoom&&this.lastBackend===backend&&this.lastReportedLost===this.contextLostCount&&this.isMoving&&now-this.lastReportAt<200)return
    this.lastZoom=zoom;this.lastBackend=backend;this.lastReportedLost=this.contextLostCount;this.lastReportAt=now
    const metrics:RenderMetrics={
      backend,
      zoom,
      frameMs:this.lastFrameMs,
      gpuMs:this.cpu?null:this.lastGpuMs,
      fps:this.fps,
      drawCalls:this.lastDrawCalls,
      triangles:this.lastTriangles,
      vertices:this.activeVertices(),
      pixelWidth:this.width,
      pixelHeight:this.height,
      dpr:this.lastDpr,
      contextLostCount:this.contextLostCount,
    }
    this.report(backend,zoom,metrics)
  }
  private draw(width:number,height:number,isExport=false){
    if(!this.model)return
    if(isExport){
      const savedModel=this.model
      const exportTarget=this.activeMorph
        ?buildMorphFinalGeometry(this.activeMorph)
        :(this.pendingModel??this.model)
      const swapped=Boolean(exportTarget&&exportTarget!==this.model)
      const savedMid=this.mid.clone()
      const savedRadius=this.radius
      const savedPan=this.pan.clone()
      const savedZoom=this.zoom
      const savedBand=this.band
      try{
        if(swapped&&exportTarget){
          this.bindAndApplyModel(exportTarget)
          if(savedBand>=0){this.band=-2;this.select(savedBand)}
        }
        this.setShaderDiffFade(1)
        if(this.fitInterp){
          this.mid.copy(this.toMid)
          this.radius=this.toRadius
          this.pan.copy(this.toPan)
          this.zoom=this.toZoom
        }
        const cam=this.camera(width,height)
        if(this.width!==width||this.height!==height){
          this.width=width;this.height=height
          if(this.cpu){this.soft.width=width;this.soft.height=height}
          else this.gpu!.setSize(width,height,false)
        }
        if(this.cpu){
          const ctx=this.soft.getContext('2d');if(!ctx)throw Error('Canvas unavailable')
          software(ctx,this.model,cam,this.look,this.band,1)
        }else{
          this.gpu!.setRenderTarget(null)
          this.gpu!.render(this.scene,cam)
        }
      }finally{
        if(swapped&&savedModel){
          const isDiffDissolve=this.transitionMode==='local-diff'&&Boolean(this.pendingModel)
          const sw=this.transitionMode==='local-diff'?(isDiffDissolve?this.diffPrevWeights:this.diffNextWeights):undefined
          const tw=this.transitionMode==='local-diff'?(isDiffDissolve?this.diffPrevTubeWeights:this.diffNextTubeWeights):undefined
          this.bindAndApplyModel(savedModel,sw,tw)
          if(savedBand>=0){this.band=-2;this.select(savedBand)}
        }
        this.mid.copy(savedMid)
        this.radius=savedRadius
        this.pan.copy(savedPan)
        this.zoom=savedZoom
      }
      return
    }

    const cam=this.camera(width,height)
    if(this.width!==width||this.height!==height){
      this.width=width;this.height=height
      if(this.cpu){this.soft.width=width;this.soft.height=height}
      else this.gpu!.setSize(width,height,false)
    }
    const isMorph=this.transitionMode==='layout-morph'&&Boolean(this.activeMorph)
    const isLocalDiff=this.transitionMode==='local-diff'&&this.phase!=='idle'
    const meshAlpha=isMorph?1:this.currentMeshAlpha()
    const particleAlpha=isMorph?0:this.currentParticleAlpha()
    const t0=performance.now()
    if(this.cpu){
      const ctx=this.soft.getContext('2d');if(!ctx)throw Error('Canvas unavailable')
      if(isLocalDiff){
        const isDissolving=Boolean(this.pendingModel)
        software(ctx,this.model,cam,this.look,this.band,1,{
          diffFade:meshAlpha,
          diffWeights:isDissolving?this.diffPrevWeights:this.diffNextWeights,
          tubeDiffWeights:isDissolving?this.diffPrevTubeWeights:this.diffNextTubeWeights,
        })
      }else if(meshAlpha>.001){
        software(ctx,this.model,cam,this.look,this.band,meshAlpha)
      }else{
        ctx.clearRect(0,0,width,height)
      }
      if(particleAlpha>.001&&this.fromField&&this.toField&&this.cpuPicks.length>0){
        const focusDistance=cam.position.distanceTo(this.mid)
        softwareParticles(ctx,this.fromField,this.toField,this.seeds,this.cpuPicks,this.currentFlightParams(),particleAlpha,cam,this.look,focusDistance)
      }
      const drewMesh=isLocalDiff||meshAlpha>.001
      this.lastDrawCalls=(drewMesh?(this.look.surface||this.look.wire?1:0)+(this.look.boundary?1:0):0)+(particleAlpha>.001?1:0)
      this.lastTriangles=drewMesh?((this.look.surface||this.look.wire)?this.model.faces.length/3:0)+(this.look.boundary?this.model.tube.faces.length/3:0):0
    }else{
      const gl=this.gpu!.getContext() as WebGL2RenderingContext
      this.pollGpuTimer(gl)
      let startedQuery=false
      if(this.timerExt&&!this.gpuQueryPending&&!gl.isContextLost()){
        try{
          if(!this.gpuQuery)this.gpuQuery=gl.createQuery()
          if(this.gpuQuery){gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT,this.gpuQuery);startedQuery=true}
        }catch{startedQuery=false}
      }
      this.gpu!.getDrawingBufferSize(this.bufSize)
      const bufW=Math.max(1,this.bufSize.x)
      const bufH=Math.max(1,this.bufSize.y)
      if(isLocalDiff){
        this.setShaderDiffFade(meshAlpha)
        this.gpu!.setRenderTarget(null)
        this.gpu!.render(this.scene,cam)
      }else{
        this.setShaderDiffFade(1)
        if(meshAlpha>=.999){
          this.gpu!.setRenderTarget(null)
          this.gpu!.render(this.scene,cam)
        }else if(meshAlpha>.001&&this.pass){
          const target=this.pass.beginSceneFade(this.gpu!,bufW,bufH)
          this.gpu!.render(this.scene,cam)
          this.pass.compositeSceneFade(this.gpu!,target,meshAlpha)
        }else{
          const prevClearAlpha=this.gpu!.getClearAlpha()
          this.gpu!.getClearColor(this.tmpColor)
          this.gpu!.setRenderTarget(null)
          this.gpu!.setClearColor(0x000000,0)
          this.gpu!.clear(true,true,false)
          this.gpu!.setClearColor(this.tmpColor,prevClearAlpha)
        }
      }
      if(particleAlpha>.001&&this.pass&&this.fromField&&this.toField){
        this.pass.renderParticles(this.gpu!,{
          width:bufW,
          height:bufH,
          camera:cam,
          look:this.look,
          flight:this.currentFlightParams(),
          particleAlpha,
          focusDistance:cam.position.distanceTo(this.mid),
          renderRadius:this.radius,
        })
      }
      if(startedQuery){
        try{gl.endQuery(this.timerExt!.TIME_ELAPSED_EXT);this.gpuQueryPending=true}
        catch{this.gpuQueryPending=false}
      }
      this.lastDrawCalls=this.gpu!.info.render.calls
      this.lastTriangles=this.gpu!.info.render.triangles
    }
    this.lastFrameMs=performance.now()-t0
    this.reportMetrics(!this.isMoving)
  }
  private advanceTransition(dt:number){
    if(this.phase==='idle')return
    if(this.transitionMode==='layout-morph'&&this.activeMorph){
      this.morphElapsed=Math.min(LAYOUT_MORPH_SECONDS,this.morphElapsed+dt)
      const t=clamp(this.morphElapsed/LAYOUT_MORPH_SECONDS,0,1)
      const s=t*t*t*(10-15*t+6*t*t)
      const e=clamp(s+.08*Math.sin(Math.PI*s)*(1-s),0,1)
      this.morphSampledT=e

      const morph=this.activeMorph
      const frameBounds=sampleMorphFrame(
        morph,
        e,
        this.morphPosBuf!,
        this.morphNormBuf!,
        this.morphTubePosBuf!,
        this.morphTubeNormBuf!,
      )
      lerpFloat32(morph.base.ao,morph.toAo,e,this.morphAoBuf!)
      lerpFloat32(morph.base.field,morph.toField,e,this.morphFieldBuf!)
      lerpFloat32(morph.base.tube.ao,morph.toTubeAo,e,this.morphTubeAoBuf!)
      lerpFloat32(morph.base.tube.field,morph.toTubeField,e,this.morphTubeFieldBuf!)

      for(const geo of [this.skin.geometry,this.link.geometry]){
        for(const name of ['position','normal','ao','field']){
          const attr=geo.getAttribute(name)
          if(attr)attr.needsUpdate=true
        }
      }
      const hPos=this.highlight.geometry.getAttribute('position')
      if(hPos)hPos.needsUpdate=true
      if(this.model){
        this.model.boundingRadius=frameBounds.boundingRadius
      }

      if(this.fitInterp){
        this.mid.lerpVectors(this.fromMid,this.toMid,s)
        this.radius=this.fromRadius+(this.toRadius-this.fromRadius)*s
        this.pan.lerpVectors(this.fromPan,this.toPan,s)
        const lz0=Math.log(Math.max(this.fromZoom,1e-4))
        const lz1=Math.log(Math.max(this.toZoom,1e-4))
        this.zoom=Math.exp(lz0+(lz1-lz0)*s)
      }else{
        this.mid.set(frameBounds.mid[0],frameBounds.mid[1],frameBounds.mid[2])
        this.radius=frameBounds.boundingRadius+morph.base.radius*1.4
      }

      if(t>=1){
        const finalGeom=buildMorphFinalGeometry(morph)
        const needsRebind=Boolean(morph.finalRefined)
        this.activeMorph=null
        this.morphElapsed=0
        this.morphSampledT=0
        if(needsRebind){
          this.bindAndApplyModel(finalGeom)
        }else if(this.model){
          this.model.min=finalGeom.min
          this.model.max=finalGeom.max
          this.model.boundingRadius=finalGeom.boundingRadius
          this.model.surfaceInfo=finalGeom.surfaceInfo
        }
        if(this.fitInterp){
          this.mid.copy(this.toMid)
          this.radius=this.toRadius
          this.pan.copy(this.toPan)
          this.zoom=this.toZoom
          this.fitInterp=false
        }
        this.phase='idle'
        this.reason='none'
        this.transitionMode='global'
        this.syncDataset()
      }
      return
    }
    const p=this.activeProfile
    if(this.phase==='dissolving'){
      this.dissolveProgress=p.dissolveSeconds>1e-6?Math.min(1,this.dissolveProgress+dt/p.dissolveSeconds):1
      return
    }
    const flightSpan=p.staggerSeconds+p.flightSeconds*1.18
    if(this.phase==='morphing'){
      this.dissolveProgress=p.meshFadeOutSeconds>1e-6?Math.min(1,this.dissolveProgress+dt/p.meshFadeOutSeconds):1
      if(this.pendingModel&&this.dissolveProgress>=1){
        if(this.pendingModel!==this.model){
          if(this.transitionMode==='local-diff'){
            this.bindAndApplyModel(this.pendingModel,this.diffNextWeights,this.diffNextTubeWeights)
          }else{
            this.bindAndApplyModel(this.pendingModel)
          }
        }
        this.pendingModel=undefined
      }
      if(this.dissolveProgress>=.78){
        this.flightTime+=dt
      }
      this.updateFitInterp(flightSpan)
      const settleOverlap=Math.min(p.settleSeconds*.25,flightSpan*.18,.16)
      if(this.dissolveProgress>=1&&this.flightTime>=Math.max(0,flightSpan-settleOverlap)){
        this.phase='settling'
        this.settleProgress=0
        this.syncDataset()
      }
      return
    }
    if(this.phase==='settling'){
      this.flightTime+=dt
      this.updateFitInterp(flightSpan)
      this.settleProgress=p.settleSeconds>1e-6?Math.min(1,this.settleProgress+dt/p.settleSeconds):1
      if(this.settleProgress>=1){
        if(this.fitInterp){
          this.mid.copy(this.toMid)
          this.radius=this.toRadius
          this.pan.copy(this.toPan)
          this.zoom=this.toZoom
          this.fitInterp=false
        }
        this.diffPrevWeights=undefined
        this.diffPrevTubeWeights=undefined
        this.diffNextWeights=undefined
        this.diffNextTubeWeights=undefined
        this.transitionMode='global'
        this.applyDiffWeights()
        this.setShaderDiffFade(1)
        this.phase='idle'
        this.reason='none'
        this.activeProfile=transitionProfileFor('none')
        this.dissolveProgress=0
        this.flightTime=0
        this.settleProgress=0
        this.pendingSeq=false
        this.syncDataset()
      }
    }
  }
  private paint=(now:number)=>{
    this.frame=0
    if(!this.model||!this.active||document.hidden)return
    const dt=this.last?clamp((now-this.last)/1000,0,.05):0;this.last=now
    this.advanceTransition(dt)
    this.updateRotInterp(dt)
    const spinning=this.ride.on?!this.ride.paused:this.spin
    const moving=spinning||this.phase!=='idle'||this.rotInterp
    this.isMoving=moving
    if(spinning){
      if(this.ride.on)this.angle=(this.angle+dt*this.ride.speed/22)%1
      else this.rotation.premultiply(new Quaternion().setFromAxisAngle(new Vector3(0,0,1),dt*.38))
    }
    if(moving){
      if(!this.fpsWindowStart){this.fpsWindowStart=now;this.fpsFrames=0}
      this.fpsFrames++
      const elapsed=now-this.fpsWindowStart
      if(elapsed>=250){
        this.fps=Math.round((this.fpsFrames*1000)/elapsed)
        this.fpsFrames=0;this.fpsWindowStart=now
      }else if(this.fps===0&&elapsed>=50){
        this.fps=Math.round((this.fpsFrames*1000)/elapsed)
      }
    }else{
      this.fpsFrames=0;this.fpsWindowStart=0;this.fps=0
    }
    const w=this.host.clientWidth,h=this.host.clientHeight
    const baseCap=Math.min(this.cpu?1:2,devicePixelRatio,Math.sqrt((this.cpu?1600000:8200000)/Math.max(1,w*h)))
    const ratio=this.quick?Math.min(baseCap,this.lastFrameMs>32?.6:this.lastFrameMs>16?.75:.8):baseCap
    this.lastDpr=ratio
    if(w&&h)try{this.draw(Math.max(1,Math.round(w*ratio)),Math.max(1,Math.round(h*ratio)))}catch(e){
      if(!this.cpu){this.fallback();return}
      this.error(String(e));return
    }
    this.emitCameraChange()
    if(moving)this.invalidate()
  }
  async image(scale:number,format:'png'|'jpeg',quality:number,transparent:boolean){
    if(!this.model||!this.host.clientWidth||!this.host.clientHeight)throw Error('Preview unavailable')
    let w=this.host.clientWidth*scale,h=this.host.clientHeight*scale
    const cap=Math.min(1,4096/Math.max(w,h),Math.sqrt(12000000/(w*h)))
    w=Math.max(1,Math.round(w*cap));h=Math.max(1,Math.round(h*cap))
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h
    const ctx=canvas.getContext('2d');if(!ctx)throw Error('Export unavailable')
    if(!transparent||format==='jpeg'){ctx.fillStyle=this.look.ground;ctx.fillRect(0,0,w,h)}
    try{
      if(!this.cpu&&(!this.gpu||this.gpu.getContext().isContextLost()))this.fallback()
      if(!this.cpu){
        try{
          this.draw(w,h,true)
          if(this.gpu!.getContext().isContextLost()){this.fallback();this.draw(w,h,true)}
        }catch{
          this.fallback();this.draw(w,h,true)
        }
      }else{
        this.draw(w,h,true)
      }
      ctx.drawImage(this.cpu?this.soft:this.canvas,0,0,w,h)
    }finally{this.width=0;this.height=0;this.invalidate()}
    return new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('Image encoding failed')),'image/'+format,quality))
  }
}
