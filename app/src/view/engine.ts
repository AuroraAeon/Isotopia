import {BufferGeometry,BufferAttribute,CatmullRomCurve3,Color,DoubleSide,Mesh,MeshBasicMaterial,OrthographicCamera,PerspectiveCamera,Quaternion,Scene,Vector2,Vector3,WebGLRenderer,Matrix4} from 'three'
import type {Geometry} from '../mesh/buffers.ts'
import {initialLook,still,tint,type Look,type RenderMetrics,type Ride,type ViewAction} from './style.ts'
import {apply,material,recreate} from './material.ts'
import {software} from './software.ts'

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
const v2=(e:PointerEvent)=>new Vector2(e.clientX,e.clientY)
export class Viewer {
  private host:HTMLElement
  private canvas=document.createElement('canvas')
  private soft=document.createElement('canvas')
  private gpu?:WebGLRenderer
  private cpu=false
  private model?:Geometry
  private scene=new Scene()
  private skin=new Mesh(new BufferGeometry(),material())
  private link=new Mesh(new BufferGeometry(),material(true))
  private wire=new Mesh(this.skin.geometry,new MeshBasicMaterial({wireframe:true,transparent:true,opacity:.33,color:0x112538,depthWrite:false,side:DoubleSide}))
  private highlight=new Mesh(new BufferGeometry(),new MeshBasicMaterial({color:0xffc55d,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,side:DoubleSide}))
  private ortho=new OrthographicCamera()
  private lens=new PerspectiveCamera()
  private rotation=home()
  private pan=new Vector2()
  private zoom=1
  private mid=new Vector3()
  private radius=2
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
  private report:(os:string,zoom:number,metrics?:RenderMetrics)=>void
  private error:(msg:string)=>void
  constructor(host:HTMLElement,report:(os:string,zoom:number,metrics?:RenderMetrics)=>void,error:(msg:string)=>void){
    this.host=host;this.report=report;this.error=error
    const signal=this.abort.signal
    this.cpu=!this.createRenderer()
    host.replaceChildren(this.cpu?this.soft:this.canvas)
    this.canvas.addEventListener('webglcontextlost',e=>{
      e.preventDefault()
      this.contextLostCount++
      this.gpuQuery=null;this.gpuQueryPending=false;this.timerExt=null;this.lastGpuMs=null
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
      e.preventDefault();host.focus({preventScroll:true});host.setPointerCapture(e.pointerId)
      this.touched.set(e.pointerId,v2(e));host.dataset.drag='true'
    },{signal})
    host.addEventListener('pointermove',this.move,{signal})
    const end=(e:PointerEvent)=>{this.touched.delete(e.pointerId);if(!this.touched.size)delete host.dataset.drag}
    for(const which of ['pointerup','lostpointercapture','pointercancel'] as const)host.addEventListener(which,end,{signal})
    host.addEventListener('wheel',e=>{
      if(e.ctrlKey&&e.deltaMode!==0||this.ride.on)return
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
  private createRenderer(){
    try{
      const context=this.canvas.getContext('webgl2',{antialias:true,alpha:true,preserveDrawingBuffer:false,powerPreference:'high-performance'})
      if(context&&!context.isContextLost()){
        this.gpu=new WebGLRenderer({canvas:this.canvas,context,alpha:true,antialias:true})
        this.timerExt=context.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExt|null
        this.gpuQuery=null;this.gpuQueryPending=false;this.lastGpuMs=null
        return true
      }
    }catch{this.gpu=undefined}
    this.gpu=undefined;this.timerExt=null;this.gpuQuery=null;this.gpuQueryPending=false;this.lastGpuMs=null
    return false
  }
  private bindModelGeometry(model:Geometry){
    const {positions,faces,normals,ao,field,tube}=model
    this.skin.geometry.dispose();this.link.geometry.dispose();this.highlight.geometry.dispose()
    this.skin.geometry=geometry(positions,normals,faces);this.wire.geometry=this.skin.geometry
    this.skin.geometry.setAttribute('ao',new BufferAttribute(ao,2))
    this.skin.geometry.setAttribute('field',new BufferAttribute(field,2))
    this.link.geometry=geometry(tube.vertices,tube.normals,tube.faces)
    this.link.geometry.setAttribute('ao',new BufferAttribute(tube.ao,2))
    this.link.geometry.setAttribute('field',new BufferAttribute(tube.field,2))
    this.link.geometry.setAttribute('colorway',new BufferAttribute(new Float32Array(tube.group.length*3),3))
    this.highlight.geometry=new BufferGeometry();this.highlight.geometry.setAttribute('position',this.skin.geometry.getAttribute('position'))
    for(const geo of [this.skin.geometry,this.link.geometry]){
      for(const name of ['position','normal','ao','field','colorway']){
        const attr=geo.getAttribute(name)
        if(attr)attr.needsUpdate=true
      }
      if(geo.index)geo.index.needsUpdate=true
    }
    const hPos=this.highlight.geometry.getAttribute('position')
    if(hPos)hPos.needsUpdate=true
  }
  private restoreWebGL(){
    this.gpu?.dispose();this.gpu=undefined
    this.gpuQuery=null;this.gpuQueryPending=false;this.timerExt=null;this.lastGpuMs=null
    if(!this.createRenderer()){this.fallback();return}
    this.skin.material=recreate(this.skin.material,false)
    this.link.material=recreate(this.link.material,true)
    ;(this.wire.material as MeshBasicMaterial).dispose()
    this.wire.material=new MeshBasicMaterial({wireframe:true,transparent:true,opacity:.33,color:0x112538,depthWrite:false,side:DoubleSide})
    ;(this.highlight.material as MeshBasicMaterial).dispose()
    this.highlight.material=new MeshBasicMaterial({color:0xffc55d,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,side:DoubleSide})
    if(this.model)this.bindModelGeometry(this.model)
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
    if(this.gpu&&this.gpuQuery){
      try{const gl=this.gpu.getContext() as WebGL2RenderingContext;if(!gl.isContextLost())gl.deleteQuery(this.gpuQuery)}catch{}
    }
    this.gpuQuery=null;this.gpuQueryPending=false;this.timerExt=null
    this.skin.geometry.dispose();this.link.geometry.dispose();this.highlight.geometry.dispose()
    this.skin.material.dispose();this.link.material.dispose();this.wire.material.dispose();this.highlight.material.dispose()
    this.gpu?.dispose();this.gpu?.forceContextLoss();this.host.replaceChildren()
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
    const angle=Math.hypot(x,y)
    if(angle>0)this.rotation.multiply(new Quaternion().setFromAxisAngle(new Vector3(-y,-x,0).normalize(),angle)).normalize()
  }
  private move=(e:PointerEvent)=>{
    const start=this.touched.get(e.pointerId)
    if(!start||this.ride.on)return
    const end=v2(e),diff=end.clone().sub(start)
    const scale=Math.max(1,Math.min(this.host.clientHeight,this.host.clientWidth))
    if(this.touched.size===2){
      for(const [id,p] of this.touched)if(id!==e.pointerId){const before=p.distanceTo(start);if(before>1)this.scale(p.distanceTo(end)/before)}
      this.pan.addScaledVector(diff,.5/scale)
    }else if(e.buttons&4||e.shiftKey)this.pan.addScaledVector(diff,1/scale)
    else if(e.buttons&2)this.scale(Math.exp(-diff.y*.008))
    else this.rotate(diff.x*4/scale,diff.y*4/scale)
    this.touched.set(e.pointerId,end);this.fast()
  }
  action(cmd:ViewAction){
    if(cmd==='fit'||cmd==='reset'){this.pan.set(0,0);this.zoom=1;if(cmd==='reset')this.rotation.copy(home())}
    else if(cmd==='in'||cmd==='out')this.scale(cmd==='in'?1.2:1/1.2)
    else if(cmd==='left'||cmd==='turn'||cmd==='up'||cmd==='down')this.rotate(cmd==='left'?-.18:cmd==='turn'?.18:0,cmd==='up'?-.18:cmd==='down'?.18:0)
    else {
      const eye=cmd==='top'?new Vector3(0,0,1):cmd==='front'?new Vector3(0,-1,0):new Vector3(1,0,0)
      this.rotation.setFromRotationMatrix(new Matrix4().lookAt(eye,new Vector3(),cmd==='top'?new Vector3(0,1,0):new Vector3(0,0,1)))
      this.zoom=1;this.pan.set(0,0)
    }
    this.invalidate()
  }
  setModel(model:Geometry,fit:boolean){
    if(this.model===model)return
    this.model=model;this.path=undefined;this.angle=0
    this.bindModelGeometry(model)
    this.mid.set((model.min[0]+model.max[0])*.5,(model.min[1]+model.max[1])*.5,(model.min[2]+model.max[2])*.5)
    const withRadius=model as Geometry & {boundingRadius?:number}
    let br=withRadius.boundingRadius
    if(typeof br!=='number'||!Number.isFinite(br)){
      const positions=model.positions,mx=this.mid.x,my=this.mid.y,mz=this.mid.z
      let sq=0
      for(let i=0;i<positions.length;i+=3){
        const dx=positions[i]-mx,dy=positions[i+1]-my,dz=positions[i+2]-mz
        const d2=dx*dx+dy*dy+dz*dz
        if(d2>sq)sq=d2
      }
      br=Math.sqrt(sq)
    }
    this.radius=br+model.radius*1.4
    if(fit)this.action('fit')
    const old=this.band;this.band=-2;this.select(old);this.setLook(this.look,true)
  }
  select(k:number){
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
    const recolor=newMesh||look.edge!==this.look.edge
    this.look=look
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
    if(ride.restart!==this.ride.restart||ride.track!==this.ride.track||ride.on!==this.ride.on){this.path=undefined;this.angle=0}
    this.ride=ride;this.spin=spin;this.last=0;this.invalidate()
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
    const cam=this.camera(width,height)
    if(this.width!==width||this.height!==height){
      this.width=width;this.height=height
      if(this.cpu){this.soft.width=width;this.soft.height=height}
      else this.gpu!.setSize(width,height,false)
    }
    const t0=performance.now()
    if(this.cpu){
      const ctx=this.soft.getContext('2d');if(!ctx)throw Error('Canvas unavailable')
      software(ctx,this.model,cam,this.look,this.band)
      if(!isExport){
        this.lastDrawCalls=(this.look.surface||this.look.wire?1:0)+(this.look.boundary?1:0)
        this.lastTriangles=((this.look.surface||this.look.wire)?this.model.faces.length/3:0)+(this.look.boundary?this.model.tube.faces.length/3:0)
      }
    }else{
      const gl=this.gpu!.getContext() as WebGL2RenderingContext
      this.pollGpuTimer(gl)
      let startedQuery=false
      if(!isExport&&this.timerExt&&!this.gpuQueryPending&&!gl.isContextLost()){
        try{
          if(!this.gpuQuery)this.gpuQuery=gl.createQuery()
          if(this.gpuQuery){gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT,this.gpuQuery);startedQuery=true}
        }catch{startedQuery=false}
      }
      this.gpu!.render(this.scene,cam)
      if(startedQuery){
        try{gl.endQuery(this.timerExt!.TIME_ELAPSED_EXT);this.gpuQueryPending=true}
        catch{this.gpuQueryPending=false}
      }
      if(!isExport){
        this.lastDrawCalls=this.gpu!.info.render.calls
        this.lastTriangles=this.gpu!.info.render.triangles
      }
    }
    if(isExport)return
    this.lastFrameMs=performance.now()-t0
    this.reportMetrics(!this.isMoving)
  }
  private paint=(now:number)=>{
    this.frame=0
    if(!this.model||!this.active||document.hidden)return
    const moving=this.ride.on?!this.ride.paused:this.spin
    this.isMoving=moving
    const dt=this.last?clamp((now-this.last)/1000,0,.06):0;this.last=now
    if(moving){
      if(this.ride.on)this.angle=(this.angle+dt*this.ride.speed/22)%1
      else this.rotation.premultiply(new Quaternion().setFromAxisAngle(new Vector3(0,0,1),dt*.38))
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
