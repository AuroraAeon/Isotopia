import {Matrix4, type Camera} from 'three'
import type {Geometry} from '../mesh/buffers.ts'
import {tint,type Look} from './style.ts'

const vp=new Matrix4()
let depthCache=new Float32Array(0)
let screenCache=new Float32Array(0)

function parseColor(hex:string){return parseInt(hex.slice(1),16)||0}

/** Depth-tested software fallback. Same mesh and view, per-face lighting. */
export function software(ctx:CanvasRenderingContext2D,g:Geometry,camera:Camera,style:Look,band:number){
 const {width:w,height:h}=ctx.canvas
 if(w<=0||h<=0)return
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

   for(let a=0;a<tri.length;a+=3){
     const t0=tri[a],i=t0*3,j=tri[a+1]*3,k=tri[a+2]*3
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
             depth[idx]=z
             const p4=idx*4
             if(line){pixels[p4]=red*.35;pixels[p4+1]=green*.35;pixels[p4+2]=blue*.35}
             else{pixels[p4]=red;pixels[p4+1]=green;pixels[p4+2]=blue}
             pixels[p4+3]=255
           }else if(entered)break
         }
       }else{
         for(let x=lowX;x<=highX;x++,idx++,m+=dmDx,n+=dnDx,l+=dlDx,z+=dzDx){
           if(m>=0&&n>=0&&l>=0){
             entered=true
             if(z<-1||z>depth[idx])continue
             depth[idx]=z
             const p4=idx*4
             pixels[p4]=red;pixels[p4+1]=green;pixels[p4+2]=blue;pixels[p4+3]=255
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
