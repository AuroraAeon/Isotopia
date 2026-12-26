import {Matrix4, type Camera} from 'three'
import type {Geometry} from '../mesh/buffers.ts'
import {evalParticleFlight, evalParticleVisibility, isLightGround, type FlightParams, type ParticleField} from './particles.ts'
import {tint,type Look} from './style.ts'

const vp=new Matrix4()
let depthCache=new Float32Array(0)
let screenCache=new Float32Array(0)
let particleCanvas:HTMLCanvasElement|null=null
let particleCtx:CanvasRenderingContext2D|null=null
let particleSheet:ImageData|null=null
const flightOut=new Float32Array(8)

function parseColor(hex:string){return parseInt(hex.slice(1),16)||0}
function smoothstep(edge0:number,edge1:number,x:number){
 const t=Math.min(1,Math.max(0,(x-edge0)/(edge1-edge0)))
 return t*t*(3-2*t)
}

export type SoftwareDiffOptions={
 diffFade?:number
 diffWeights?:Float32Array
 tubeDiffWeights?:Float32Array
}

/** Depth-tested software fallback. Same mesh and view, per-face lighting. */
export function software(ctx:CanvasRenderingContext2D,g:Geometry,camera:Camera,style:Look,band:number,meshAlpha=1,diffOpts?:SoftwareDiffOptions){
 const {width:w,height:h}=ctx.canvas
 if(w<=0||h<=0)return
 const alpha=Number.isFinite(meshAlpha)?Math.min(1,Math.max(0,meshAlpha)):1
 const diffFade=diffOpts?.diffFade!==undefined&&Number.isFinite(diffOpts.diffFade)?Math.min(1,Math.max(0,diffOpts.diffFade)):1
 if(alpha<=.001){
   if(typeof ctx.clearRect==='function')ctx.clearRect(0,0,w,h)
   return
 }
 const alphaByte=alpha>=.999?255:Math.round(255*alpha)
 if(alphaByte<=0){
   if(typeof ctx.clearRect==='function')ctx.clearRect(0,0,w,h)
   return
 }
 const img=ctx.createImageData(w,h),pixels=img.data
 const pixelCount=w*h
 const depth=pixelCount<=2_000_000
   ?(depthCache.length>=pixelCount?depthCache.subarray(0,pixelCount):(depthCache=new Float32Array(pixelCount)))
   :new Float32Array(pixelCount)
 depth.fill(1)

 vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
 const e=vp.elements
 const e0=e[0],e1=e[1],e2=e[2],e3=e[3]
 const e4=e[4],e5=e[5],e6=e[6],e7=e[7]
 const e8=e[8],e9=e[9],e10=e[10],e11=e[11]
 const e12=e[12],e13=e[13],e14=e[14],e15=e[15]
 const mInv=camera.matrixWorldInverse.elements
 const m0=mInv[0],m1=mInv[1],m2=mInv[2]
 const m4=mInv[4],m5=mInv[5],m6=mInv[6]
 const m8=mInv[8],m9=mInv[9],m10=mInv[10]

 const front=parseColor(style.front),back=style.twoSided?parseColor(style.back):front
 const accent=parseColor(style.edge),background=parseColor(style.ground),inks=tint.map(parseColor)
 const bgR=(background>>16)&255,bgG=(background>>8)&255,bgB=background&255
 const rad=style.light*Math.PI/180
 const lx0=-Math.sin(rad),ly0=Math.cos(rad),lz0=.62
 const lInv=1/Math.sqrt(lx0*lx0+ly0*ly0+lz0*lz0)
 const lx=lx0*lInv,ly=ly0*lInv,lz=lz0*lInv
 const hw=w*.5,hh=h*.5

 function draw(pipe:boolean){
   const {tube}=g
   const pos=pipe?tube.vertices:g.positions,tri=pipe?tube.faces:g.faces
   const screen=pos.length<=1_500_000
     ?(screenCache.length>=pos.length?screenCache.subarray(0,pos.length):(screenCache=new Float32Array(pos.length)))
     :new Float32Array(pos.length)
   const expand=pipe?(style.thickness-1)*g.radius:0
   const tn=tube.normals
   for(let a=0;a<pos.length;a+=3){
     let vx=pos[a],vy=pos[a+1],vz=pos[a+2]
     if(pipe){vx+=tn[a]*expand;vy+=tn[a+1]*expand;vz+=tn[a+2]*expand}
     const cw=e3*vx+e7*vy+e11*vz+e15
     const invW=cw!==0?1/cw:0
     screen[a]=((e0*vx+e4*vy+e8*vz+e12)*invW+1)*hw
     screen[a+1]=(1-(e1*vx+e5*vy+e9*vz+e13)*invW)*hh
     screen[a+2]=(e2*vx+e6*vy+e10*vz+e14)*invW
   }

   const opacity=pipe?1:style.opacity,invOpacity=1-opacity
   const bgRo=bgR*invOpacity,bgGo=bgG*invOpacity,bgBo=bgB*invOpacity
   const wireMode=style.wire&&!pipe,drawSurface=pipe||style.surface
   const groupArr=tube.group,ownerArr=g.owner
   const weights=pipe?diffOpts?.tubeDiffWeights:diffOpts?.diffWeights

   for(let a=0;a<tri.length;a+=3){
     const t0=tri[a],t1=tri[a+1],t2=tri[a+2]
     let triAlphaByte=alphaByte
     if(weights&&diffFade<.999){
       const w0=t0<weights.length?weights[t0]:1
       const w1=t1<weights.length?weights[t1]:1
       const w2=t2<weights.length?weights[t2]:1
       const wAvg=Math.min(1,Math.max(0,(w0+w1+w2)/3))
       const triFade=1-wAvg+wAvg*diffFade
       if(triFade<=.002)continue
       triAlphaByte=triFade>=.999?alphaByte:Math.round(alphaByte*triFade)
       if(triAlphaByte<=0)continue
     }
     const i=t0*3,j=t1*3,k=t2*3
     const z0=screen[i+2],z1=screen[j+2],z2=screen[k+2]
     const minZ=z0<z1?(z0<z2?z0:z2):(z1<z2?z1:z2)
     const maxZ=z0>z1?(z0>z2?z0:z2):(z1>z2?z1:z2)
     if(maxZ<-1||minZ>1||!Number.isFinite(minZ+maxZ))continue

     const x0=screen[i],x1=screen[j],x2=screen[k]
     const y0=screen[i+1],y1=screen[j+1],y2=screen[k+1]
     const ax=x1-x0,ay=y1-y0,bx=x2-x0,by=y2-y0
     const area=ax*by-ay*bx
     if(!(pipe?area<-1e-8:Math.abs(area)>=1e-8))continue

     const minX=x0<x1?(x0<x2?x0:x2):(x1<x2?x1:x2)
     const maxX=x0>x1?(x0>x2?x0:x2):(x1>x2?x1:x2)
     const minY=y0<y1?(y0<y2?y0:y2):(y1<y2?y1:y2)
     const maxY=y0>y1?(y0>y2?y0:y2):(y1>y2?y1:y2)
     const lowX=Math.max(0,Math.ceil(minX-.5)),highX=Math.min(w-1,Math.floor(maxX-.5))
     const lowY=Math.max(0,Math.ceil(minY-.5)),highY=Math.min(h-1,Math.floor(maxY-.5))
     if(lowX>highX||lowY>highY)continue

     const p0x=pos[i],p0y=pos[i+1],p0z=pos[i+2]
     const abx=pos[j]-p0x,aby=pos[j+1]-p0y,abz=pos[j+2]-p0z
     const acx=pos[k]-p0x,acy=pos[k+1]-p0y,acz=pos[k+2]-p0z
     const cx=aby*acz-abz*acy,cy=abz*acx-abx*acz,cz=abx*acy-aby*acx
     const vx=m0*cx+m4*cy+m8*cz,vy=m1*cx+m5*cy+m9*cz,vz=m2*cx+m6*cy+m10*cz
     const lenSq=vx*vx+vy*vy+vz*vz
     let invLen=lenSq>0?1/Math.sqrt(lenSq):0
     if(area>0)invLen=-invLen
     const u=(vx*lx+vy*ly+vz*lz)*invLen*.5+.5
     let gain=.51+.57*u
     if(!pipe&&g.field){
       const uAvg=(g.field[t0*2]+g.field[tri[a+1]*2]+g.field[tri[a+2]*2])/3
       gain*=1.07-0.16*uAvg
     }

     const group=pipe?groupArr[t0]:0
     const hex=pipe?(style.colors&&group?inks[(group-1)%inks.length]:accent):band>=0&&ownerArr[a/3]===band?0xffcc59:area<0?front:back
     const go=gain*opacity
     const red=((hex>>16)&255)*go+bgRo
     const green=((hex>>8)&255)*go+bgGo
     const blue=(hex&255)*go+bgBo

     const invArea=1/area
     const dmDx=by*invArea,dmDy=-bx*invArea
     const dnDx=-ay*invArea,dnDy=ax*invArea
     const dlDx=-(dmDx+dnDx),dlDy=-(dmDy+dnDy)
     const dzDx=z0*dlDx+z1*dmDx+z2*dnDx
     const dzDy=z0*dlDy+z1*dmDy+z2*dnDy

     const sx0=lowX+.5-x0,sy0=lowY+.5-y0
     let mRow=(sx0*by-sy0*bx)*invArea
     let nRow=(ax*sy0-ay*sx0)*invArea
     let lRow=1-mRow-nRow
     let zRow=z0*lRow+z1*mRow+z2*nRow

     const stroke=wireMode?.65*Math.max(Math.sqrt(ax*ax+ay*ay),Math.sqrt(bx*bx+by*by),Math.sqrt((ax-bx)*(ax-bx)+(ay-by)*(ay-by)))*Math.abs(invArea):0

     for(let y=lowY;y<=highY;y++){
       let m=mRow,n=nRow,l=lRow,z=zRow
       let idx=lowX+w*y
       let entered=false
       if(stroke>0){
         for(let x=lowX;x<=highX;x++,idx++,m+=dmDx,n+=dnDx,l+=dlDx,z+=dzDx){
           if(m>=0&&n>=0&&l>=0){
             entered=true
             if(z<-1||z>depth[idx])continue
             const minW=m<n?(m<l?m:l):(n<l?n:l)
             const line=minW<stroke
             if(!drawSurface&&!line)continue
             if(triAlphaByte>=128)depth[idx]=z
             const p4=idx*4
             if(line){pixels[p4]=red*.35;pixels[p4+1]=green*.35;pixels[p4+2]=blue*.35}
             else{pixels[p4]=red;pixels[p4+1]=green;pixels[p4+2]=blue}
             pixels[p4+3]=triAlphaByte
           }else if(entered)break
         }
       }else{
         for(let x=lowX;x<=highX;x++,idx++,m+=dmDx,n+=dnDx,l+=dlDx,z+=dzDx){
           if(m>=0&&n>=0&&l>=0){
             entered=true
             if(z<-1||z>depth[idx])continue
             if(triAlphaByte>=128)depth[idx]=z
             const p4=idx*4
             pixels[p4]=red;pixels[p4+1]=green;pixels[p4+2]=blue;pixels[p4+3]=triAlphaByte
           }else if(entered)break
         }
       }
       mRow+=dmDy;nRow+=dnDy;lRow=1-mRow-nRow;zRow=z0*lRow+z1*mRow+z2*nRow
     }
   }
 }
 if(style.surface||style.wire)draw(false)
 if(style.boundary)draw(true)
 ctx.putImageData(img,0,0)
}

function ensureParticleSurface(w:number,h:number){
 if(typeof document==='undefined')return null
 if(!particleCanvas)particleCanvas=document.createElement('canvas')
 if(particleCanvas.width!==w||particleCanvas.height!==h){
   particleCanvas.width=w
   particleCanvas.height=h
   particleCtx=null
   particleSheet=null
 }
 if(!particleCtx)particleCtx=particleCanvas.getContext('2d')
 if(!particleCtx)return null
 if(!particleSheet||particleSheet.width!==w||particleSheet.height!==h){
   particleSheet=particleCtx.createImageData(w,h)
 }
 return{canvas:particleCanvas,pCtx:particleCtx,sheet:particleSheet}
}

function stamp(
 data:Uint8ClampedArray,
 width:number,
 height:number,
 x:number,
 y:number,
 size:number,
 c:Float32Array,
 alpha:number,
 light:boolean,
){
 const r=size*.5
 const round=size>=4
 const red=c[4]*255,green=c[5]*255,blue=c[6]*255
 const left=Math.max(0,Math.floor(x-r))
 const right=Math.min(width-1,Math.ceil(x+r)-1)
 const top=Math.max(0,Math.floor(y-r))
 const bottom=Math.min(height-1,Math.ceil(y+r)-1)
 if(left>right||top>bottom)return
 for(let py=top;py<=bottom;py++){
   const dy=py+.5-y
   const tall=round?1:Math.min(y+r,py+1)-Math.max(y-r,py)
   for(let px=left;px<=right;px++){
     const dx=px+.5-x
     const cover=round
       ?Math.min(1,r+.5-Math.sqrt(dx*dx+dy*dy))
       :tall*(Math.min(x+r,px+1)-Math.max(x-r,px))
     const add=alpha*cover
     if(add<=0)continue
     const j=(py*width+px)*4
     const kept=(data[j+3]/255)*(light?1-add:1)
     const sum=Math.min(1,kept+add)
     data[j]=(data[j]*kept+red*add)/sum
     data[j+1]=(data[j+1]*kept+green*add)/sum
     data[j+2]=(data[j+2]*kept+blue*add)/sum
     data[j+3]=sum*255
   }
 }
}

/** CPU fallback dot-matrix particle transition rasterizer (composited cleanly over mesh). */
export function softwareParticles(
 ctx:CanvasRenderingContext2D,
 from:ParticleField,
 to:ParticleField,
 seeds:Float32Array,
 picks:Uint32Array,
 flight:FlightParams,
 particleAlpha:number,
 camera:Camera,
 look:Look,
 focusDistance:number,
){
 const {width:w,height:h}=ctx.canvas
 if(w<=0||h<=0||picks.length===0)return
 const pAlpha=Number.isFinite(particleAlpha)?Math.min(1,Math.max(0,particleAlpha)):0
 if(pAlpha<=.001)return
 const count=Math.min(from.count,to.count,Math.floor(from.pos.length/4),Math.floor(to.pos.length/4))
 if(count<=0)return

 const surface=ensureParticleSurface(w,h)
 if(!surface)return
 const {canvas,pCtx,sheet}=surface
 const data=sheet.data
 data.fill(0)

 vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
 const e=vp.elements
 const e0=e[0],e1=e[1],e3=e[3]
 const e4=e[4],e5=e[5],e7=e[7]
 const e8=e[8],e9=e[9],e11=e[11]
 const e12=e[12],e13=e[13],e15=e[15]

 const mv=camera.matrixWorldInverse.elements
 const mv2=mv[2],mv6=mv[6],mv10=mv[10],mv14=mv[14]

 const pm=camera.projectionMatrix.elements
 const isOrtho=Math.abs(pm[15]-1)<1e-4||Boolean((camera as {isOrthographicCamera?:boolean}).isOrthographicCamera)
 const projScale=h*.5*Math.abs(pm[5])

 const hw=w*.5,hh=h*.5
 const light=isLightGround(look.ground)
 const stride=Math.max(1,count/Math.max(1,picks.length))
 const grow=Math.sqrt(stride)
 const invScale=Number.isFinite(flight.invScale)&&flight.invScale>0?flight.invScale:1
 const focus=Number.isFinite(focusDistance)&&focusDistance>0?focusDistance:1

 for(let k=0;k<picks.length;k++){
   const idx=picks[k]
   if(idx>=count)continue
   const vis=evalParticleVisibility(from.delay[idx]??0,to.delay[idx]??0,flight.dissolve??1,flight.settle??0)
   if(vis<=.002)continue
   evalParticleFlight(from.pos,from.col,to.pos,to.col,to.delay,seeds,idx,flight,flightOut)
   const px=flightOut[0],py=flightOut[1],pz=flightOut[2],pw=flightOut[3]*(.45+.55*vis)
   const vz=mv2*px+mv6*py+mv10*pz+mv14
   const viewDepth=-vz
   if(!(viewDepth>.05))continue
   const cw=e3*px+e7*py+e11*pz+e15
   if(!(cw>1e-6))continue
   const invW=1/cw
   const sx=((e0*px+e4*py+e8*pz+e12)*invW+1)*hw
   const sy=(1-(e1*px+e5*py+e9*pz+e13)*invW)*hh
   if(!Number.isFinite(sx+sy)||sx<-16||sx>w+16||sy<-16||sy>h+16)continue

   const scaledDepth=viewDepth*invScale
   const sharpRaw=(isOrtho?pw*projScale:(pw*projScale)/viewDepth)*grow
   let blur=0
   let nearFade=1
   let fogFade=1
   if(isOrtho){
     fogFade=Math.exp(-Math.max(0,(viewDepth-focus)*invScale)*.06)
   }else{
     blur=Math.min(6,(Math.abs(viewDepth-focus)*invScale/Math.max(scaledDepth,.05))*.01*projScale)
     nearFade=smoothstep(.04,.3,scaledDepth)
     fogFade=Math.exp(-Math.max(0,scaledDepth-.4)*.06)
   }
   const size=Math.min(14,Math.max(1,sharpRaw+blur))
   const sharpClamped=Math.min(14,Math.max(.25,sharpRaw))
   const energy=Math.min(1,(sharpClamped*sharpClamped)/(size*size))
   const alpha=Math.min(1,flightOut[7]*.95*energy*nearFade*fogFade)*vis
   if(alpha<.015)continue
   stamp(data,w,h,sx,sy,size,flightOut,alpha,light)
 }

 if(pAlpha<.999){
   for(let k=3;k<data.length;k+=4){
     if(data[k]!==0)data[k]=Math.round(data[k]*pAlpha)
   }
 }
 pCtx.putImageData(sheet,0,0)
 ctx.save()
 ctx.globalAlpha=1
 ctx.globalCompositeOperation='source-over'
 ctx.drawImage(canvas,0,0)
 ctx.restore()
}
