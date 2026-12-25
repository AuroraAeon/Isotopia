import type { Surface } from '../math/braid.ts'
import { relax, refine } from './smooth.ts'

export const layouts=['Classic','Tapered','Domes','Circular braid','Fan','Petals','Ribbon','Drum'] as const
export type Layout=typeof layouts[number]
export type Shape={layout:Layout; width:number; height:number; bow:number; taper:number; resolution:number; smooth:number; refine:number; repulsion:number}
export const defaults:Shape={layout:'Classic',width:1,height:1,bow:1,taper:0,resolution:2,smooth:5,refine:0,repulsion:1}
export type StageTimings={
  parseMs:number
  reduceMs:number
  buildMs:number
  smoothMs:number
  refineMs:number
  bufferMs:number
  totalMs:number
}
export type Net={positions:Float32Array; faces:Uint32Array; loops:Uint32Array[]; owner:Int32Array}
export type Model=Net & {radius:number; quality:number; parts:number; chi:number; genus:number; buildTime:number; timings:StageTimings}
const tau=2*Math.PI
export const maxFaces=420000

/** Helicoidal-saddle Seifert surface builder.
 * One sculpted disk per lane, one ribbon per letter, sharing port joints by index.
 * Tilted ports carry helical pitch into the disks, and empty disk lobes recess
 * into inward saddle waists with smooth elevation waves for balanced 3D topology. */
export function build(s:Surface,opts:Shape=defaults):Model {
  const start=performance.now()
  const {bands,n,orientation}=s, m=bands.length
  const {layout,width,height,bow,taper,resolution,smooth,repulsion}=opts
  if(!layouts.includes(layout)||![width,height,bow,taper,resolution,smooth,repulsion,opts.refine].every(Number.isFinite)||
    width<.35||width>1.55||height<.6||height>1.65||bow<.5||bow>1.6||Math.abs(taper)>.8||
    !Number.isInteger(resolution)||resolution<1||resolution>4||!Number.isInteger(smooth)||smooth<0||smooth>8||
    !Number.isInteger(opts.refine)||opts.refine<0||opts.refine>3||repulsion<0||repulsion>3)throw Error('Invalid geometry parameters')
  const fan=layout==='Fan'||layout==='Petals', domed=layout==='Domes'||layout==='Petals'
  const gap=(domed?1.65:layout==='Circular braid'?.66:1.38)*height
  const slot=tau/Math.max(m,3), phase=(m===4?Math.PI/4:0)
  const half=Math.min(.46*slot,.33*gap,.68,slot*.32*width)
  const portHalf=half+Math.min(half*.28,Math.max(0,(slot*.5-half)*.45))
  const bulge=(layout==='Circular braid'?.48:layout==='Ribbon'?.68:1.06)*bow
  const incident:number[][]=Array.from({length:n},()=>[])
  for(let k=0;k<m;k++) {
    incident[bands[k].i-1].push(2*k)
    incident[bands[k].j-1].push(2*k+1)
  }
  const diskScale=m===0?1:(layout==='Circular braid'?.98:layout==='Tapered'?.94:layout==='Drum'?.90:layout==='Ribbon'?.90:.85)
  const baseR=(d:number)=>(incident[d].length===0?1:diskScale)*(1+(layout==='Tapered'?.32:0)*(1-2*d/Math.max(1,n-1)))
  const levels=new Float64Array(n)
  for(let d=0;d<n;d++)levels[d]=((n-1)/2-d)*gap

  let q=resolution
  const makeDims=(qq:number)=>({
    cols:qq===1?2:2*qq+2,
    rings:domed?(qq===1?4:4*qq+2):(qq===1?2:3*qq+1),
    stepMul:qq>=2?12+4*qq:6+4*qq,
  })
  const estimate=(qq:number)=>{
    const {cols,rings,stepMul}=makeDims(qq)
    let fTotal=0
    for(let d=0;d<n;d++){
      const row=incident[d]
      let ringLen=row.length?row.length*(cols+1):24*qq
      if(row.length){
        const fSteps=Math.max(3,2*qq+2)
        ringLen+=row.length*Math.max(2,Math.ceil(32*qq/Math.max(row.length,1))+2*fSteps)
      }
      fTotal+=(2*rings-1)*ringLen
    }
    for(let k=0;k<m;k++){
      const {i,j,twist}=bands[k]
      fTotal+=2*cols*(stepMul*Math.abs(twist)+2*(j-i-1))
    }
    return 4**opts.refine*fTotal
  }
  while(q>1&&estimate(q)>maxFaces)q--
  const {cols,rings,stepMul}=makeDims(q)
  const angles=(k:number)=>phase+tau*k/Math.max(1,m)
  const sz=layout==='Ribbon'?.32:.45

  // Local angular clearance per port on its incident disk, then per-band port & helicoidal tilt parameters.
  const portLocalHalf=new Float64Array(2*m)
  for(let d=0;d<n;d++){
    const row=incident[d], rl=row.length
    if(!rl)continue
    for(let l=0;l<rl;l++){
      const port=row[l]
      if(rl===1){
        portLocalHalf[port]=.58
      }else{
        const prevPort=row[l===0?rl-1:l-1], nextPort=row[l+1<rl?l+1:0]
        const a=angles(port>>1), prevAng=angles(prevPort>>1), nextAng=angles(nextPort>>1)
        const gapPrev=a-prevAng+(l===0?tau:0)
        const gapNext=nextAng-a+(l===rl-1?tau:0)
        portLocalHalf[port]=Math.min(.58,.24*Math.min(gapPrev,gapNext))
      }
    }
  }

  const bHalfWidth=new Float64Array(m), bArch=new Float64Array(m), bSteps=new Int32Array(m)
  const bWSeam=new Float64Array(2*m), bThetaW=new Float64Array(2*m), bRSeam=new Float64Array(2*m)
  const bZSeam=new Float64Array(2*m), bSlope=new Float64Array(2*m), bAlpha=new Float64Array(2*m), bTiltShare=new Float64Array(2*m)
  let tube=Math.max(1e-4,Math.min(.039,.205*half,.22*Math.max(.0001,slot-2*half)))

  const tiltCap=layout==='Circular braid'||layout==='Ribbon'?0:.155
  for(let k=0;k<m;k++){
    const {i,j,twist}=bands[k], absT=Math.abs(twist)
    const widthCap=absT===1&&layout!=='Circular braid'&&layout!=='Ribbon'
      ?Math.min(.33*gap,.35*bulge,.45)
      :Math.min(.29*gap,.32*bulge,.42)/Math.sqrt(absT)
    const halfWidthK=Math.min(Math.sin(half),widthCap)
    const archK=Math.max(bulge,halfWidthK*1.72,j-i>1?.94+.14*Math.min(4,j-i-1):0)
    const stepsK=stepMul*absT+2*(j-i-1)
    bHalfWidth[k]=halfWidthK; bArch[k]=archK; bSteps[k]=stepsK
    const spanZ=Math.abs(levels[i-1]-levels[j-1]), dRout=Math.PI*archK
    const tanPsi0=Math.min(.50,(sz*spanZ)/Math.max(1e-4,dRout))
    const useCat=absT===1&&layout!=='Circular braid'
    for(let end=0;end<2;end++){
      const pIdx=2*k+end, d=end===0?i-1:j-1, rDisk=baseR(d)
      const wBase=Math.min(rDisk*Math.sin(portHalf),halfWidthK*1.10)
      const wSeam=useCat?Math.max(wBase,Math.min(rDisk*Math.sin(portLocalHalf[pIdx]),halfWidthK*1.26,.38*rDisk)):wBase
      const thetaW=Math.asin(Math.min(.85,Math.max(1e-4,wSeam/rDisk)))
      const rFlare=Math.min(.07*rDisk,.155*archK)
      const rSeam=rDisk*Math.cos(thetaW)+rFlare
      const dzMag=Math.min(.105*gap,(rSeam*tanPsi0)/3)
      const sigmaZ=end===0?-1:1
      bWSeam[pIdx]=wSeam; bThetaW[pIdx]=thetaW; bRSeam[pIdx]=rSeam; bZSeam[pIdx]=levels[d]+sigmaZ*dzMag
      bTiltShare[pIdx]=absT===1?Math.min(tiltCap,.34*portLocalHalf[pIdx]):0
      bAlpha[pIdx]=Math.atan2(wSeam*Math.cos(Math.PI*bTiltShare[pIdx]),rSeam)
    }
    const dZout=sz*Math.abs(bZSeam[2*k+1]-bZSeam[2*k]), slopeRatio=dZout/Math.max(1e-8,dRout)
    bSlope[2*k]=-bRSeam[2*k]*slopeRatio; bSlope[2*k+1]=bRSeam[2*k+1]*slopeRatio
    tube=Math.max(1e-4,Math.min(tube,.20*halfWidthK*(1-Math.max(0,taper)),.155*gap/absT))
  }

  const h=(domed?.38:layout==='Drum'?.14:layout==='Ribbon'?0:.075)*gap
  const waistFactor=layout==='Circular braid'?0:layout==='Drum'?.14:layout==='Ribbon'?.18:(domed||fan)?.24:.36

  // Unified evaluator ensures exact agreement between port joints, interior band rows, and C1 rim tangents.
  const evalBand=(k:number,u:number,xi:number):[number,number,number]=>{
    const {i,j,twist}=bands[k], absT=Math.abs(twist)
    const a=angles(k), co=Math.cos(a), si=Math.sin(a)
    const p0=2*k, p1=2*k+1, r0=baseR(i-1), r1=baseR(j-1)
    const R0=bRSeam[p0], R1=bRSeam[p1], Z0=bZSeam[p0], Z1=bZSeam[p1]
    const wSeam0=bWSeam[p0], wSeam1=bWSeam[p1], thetaW0=bThetaW[p0], thetaW1=bThetaW[p1]
    const halfWidthK=bHalfWidth[k], arch=bArch[k]
    const alpha=Math.PI*u, vary=(1-Math.cos(alpha))*.5, hump=Math.sin(alpha), cosA=Math.cos(alpha)
    let phi:number
    if(absT===1){
      const d0=bTiltShare[p0], d1=bTiltShare[p1]
      if(d0===0&&d1===0) phi=Math.PI*twist*(u-(.38*Math.sin(tau*u)+.16*Math.sin(2*tau*u))/tau)
      else phi=Math.PI*twist*(d0+Math.max(.1,1-d0-d1)*(.56*u+.44*vary))
    }else{
      phi=Math.PI*twist*(u-(.5*Math.sin(tau*u)+.25*Math.sin(2*tau*u))/tau)
    }
    const z=Z0+(Z1-Z0)*(sz*u+(1-sz)*vary)
    let r=R0+(R1-R0)*vary+arch*hump
    const run=arch*cosA+(R1-R0)*.5*hump
    const fall=(Z0-Z1)*(sz/Math.PI+(1-sz)*.5*hump)
    const length=Math.max(1e-12,Math.hypot(run,fall)), sn=Math.sin(phi)/length
    const wr=fall*sn, wz=run*sn, wt=Math.cos(phi)
    let w:number
    if(absT===1&&layout!=='Circular braid'){
      const omU=1-u, omU2=omU*omU, u2=u*u
      w=halfWidthK*(1-taper*hump*hump)+(wSeam0-halfWidthK)*(omU2*omU2)+(wSeam1-halfWidthK)*(u2*u2)
    }else{
      const wBlend=hump*hump, wEnd=wSeam0*(1-vary)+wSeam1*vary
      w=(wEnd*(1-wBlend)+halfWidthK*wBlend)*(1-taper*wBlend)
    }
    const rBaseDisk=r0+(r1-r0)*vary, thetaW=thetaW0+(thetaW1-thetaW0)*vary
    const minClear=rBaseDisk*Math.cos(thetaW)+w*Math.abs(wr)+(domed?.025:.008)*hump
    if(u>0&&u<1&&r<minClear)r=minClear
    if(u>0&&u<1&&j-i>1){
      const reach=Math.min(gap*.9,gap*.55+w+h)
      for(let d=i;d<j-1;d++){
        const dz=Math.abs(z-levels[d])
        if(dz<reach){
          const diskClear=baseR(d)*1.10+w*Math.abs(wr)+.06
          const sWeight=1-dz/reach, smoothWeight=sWeight*sWeight*(3-2*sWeight)
          const baseRSeam=R0+(R1-R0)*vary, targetR=baseRSeam+(diskClear-baseRSeam)*smoothWeight
          if(r<targetR)r=targetR
        }
      }
    }
    const offset=w*xi
    return [(r+offset*wr)*co-offset*wt*si,(r+offset*wr)*si+offset*wt*co,z+offset*wz]
  }

  type GapPlan={mode:1|2; phiR:number; phiL:number; fStepsR:number; midSteps:number; fStepsL:number; steps:number; thetaA:number; thetaB:number}
  const diskGapPlans:GapPlan[][]=new Array(n)
  let vCount=0, fCount=0, eCount=0, maxRingLen=24*q
  const diskRingLens=new Int32Array(n)
  for(let d=0;d<n;d++){
    const row=incident[d]
    let ringLen=0, diskEdges=0
    if(!row.length){
      ringLen=24*q; diskEdges=24*q; diskGapPlans[d]=[]
    }else{
      const plans:GapPlan[]=new Array(row.length)
      ringLen=row.length*(cols+1)
      for(let l=0;l<row.length;l++){
        const port=row[l], next=row[(l+1)%row.length]
        const thetaA=angles(port>>1)+bAlpha[port], thetaB=angles(next>>1)-bAlpha[next]+(l===row.length-1?tau:0)
        const Phi=Math.max(1e-6,thetaB-thetaA)
        const phiR=Math.min(.44*Phi,Math.min(.92,Math.max(.36,1.9*bThetaW[port])))
        const phiL=Math.min(.44*Phi,Math.min(.92,Math.max(.36,1.9*bThetaW[next])))
        const midArc=Phi-phiR-phiL
        if(row.length===1||Phi>2.35||(layout==='Circular braid'&&midArc>=.75)){
          const fStepsR=Math.max(3,2*q+2), fStepsL=Math.max(3,2*q+2)
          const midSteps=Math.max(4,Math.ceil(Math.max(.15,midArc)*(q===1?24:32*q)/tau))
          const steps=fStepsR+midSteps+fStepsL
          plans[l]={mode:1,phiR,phiL,fStepsR,midSteps,fStepsL,steps,thetaA,thetaB}
          ringLen+=steps-1; diskEdges+=steps
        }else{
          const steps=Phi<.08?2:Phi<.25?Math.max(3,2*q+1):Math.max(4*q+2,Math.ceil(Phi*(q===1?4:q*6))+2)
          plans[l]={mode:2,phiR:0,phiL:0,fStepsR:0,midSteps:0,fStepsL:0,steps,thetaA,thetaB}
          ringLen+=steps-1; diskEdges+=steps
        }
      }
      diskGapPlans[d]=plans
    }
    diskRingLens[d]=ringLen
    if(ringLen>maxRingLen)maxRingLen=ringLen
    vCount+=1+rings*ringLen; fCount+=(2*rings-1)*ringLen; eCount+=diskEdges
  }
  for(let k=0;k<m;k++){const steps=bSteps[k]; vCount+=(steps-1)*(cols+1); fCount+=steps*2*cols; eCount+=2*steps}
  if(fCount*4**opts.refine>maxFaces)throw RangeError('Mesh budget exceeded. Reduce refinement or shorten the word.')

  const positions=new Float32Array(vCount*3), faces=new Uint32Array(fCount*3), owner=new Int32Array(fCount)
  const nextEdge=new Int32Array(vCount).fill(-1), joints=new Int32Array(2*m*(cols+1))
  let vPtr=0, fPtr=0
  const addPoint=(x:number,y:number,z:number)=>{const idx=vPtr++,o=idx*3; positions[o]=x;positions[o+1]=y;positions[o+2]=z; return idx}
  const addFace=(a:number,b:number,c:number,tag:number,rev:boolean)=>{const o=fPtr*3; if(rev){faces[o]=a;faces[o+1]=c;faces[o+2]=b}else{faces[o]=a;faces[o+1]=b;faces[o+2]=c}; owner[fPtr++]=tag}
  const addEdge=(a:number,b:number,rev:boolean)=>{const u=rev?b:a,v=rev?a:b; if(nextEdge[u]!==-1)throw Error('Duplicate boundary arc'); nextEdge[u]=v}
  const hermite=(p0x:number,p0y:number,p0z:number,m0x:number,m0y:number,m0z:number,p1x:number,p1y:number,p1z:number,m1x:number,m1y:number,m1z:number,t:number)=>{
    const t2=t*t,t3=t2*t,h00=2*t3-3*t2+1,h10=t3-2*t2+t,h01=-2*t3+3*t2,h11=t3-t2
    return [h00*p0x+h10*m0x+h01*p1x+h11*m1x,h00*p0y+h10*m0y+h01*p1y+h11*m1y,h00*p0z+h10*m0z+h01*p1z+h11*m1z]
  }
  const portCornerTangent=(port:number,isExit:boolean):[number,number,number]=>{
    const k=port>>1,end=port&1,odd=Boolean(bands[k].twist&1),eps=1e-5
    const diskXi=isExit?1:-1, bandXi=(end===1&&odd)?-diskXi:diskXi
    let dx:number,dy:number,dz:number
    if(end===0){const p0=evalBand(k,0,bandXi),p1=evalBand(k,eps,bandXi),s=isExit?-1:1; dx=s*(p1[0]-p0[0]);dy=s*(p1[1]-p0[1]);dz=s*(p1[2]-p0[2])}
    else{const p0=evalBand(k,1-eps,bandXi),p1=evalBand(k,1,bandXi),s=isExit?1:-1; dx=s*(p1[0]-p0[0]);dy=s*(p1[1]-p0[1]);dz=s*(p1[2]-p0[2])}
    const len=Math.max(1e-12,Math.hypot(dx,dy,dz))
    return [dx/len,dy/len,dz/len]
  }

  const ringBuf=new Int32Array(maxRingLen), ringSlope=new Float64Array(maxRingLen), ringA=new Int32Array(maxRingLen), ringB=new Int32Array(maxRingLen)
  for(let d=0;d<n;d++){
    const row=incident[d], rev=orientation[d]<0, z=levels[d], r=baseR(d), ringLen=diskRingLens[d]
    let rPtr=0
    if(!row.length){
      for(let j=0;j<ringLen;j++){const ang=tau*j/ringLen; ringSlope[rPtr]=0; ringBuf[rPtr++]=addPoint(r*Math.cos(ang),r*Math.sin(ang),z)}
      for(let j=0;j<ringLen;j++)addEdge(ringBuf[j],ringBuf[j+1<ringLen?j+1:0],rev)
    }else{
      for(let l=0;l<row.length;l++){
        const port=row[l],k=port>>1,end=port&1,odd=Boolean(bands[k].twist&1),jOff=port*(cols+1)
        for(let j=0;j<=cols;j++){
          const diskXi=2*j/cols-1, bandXi=(end===1&&odd)?-diskXi:diskXi
          const [px,py,pz]=evalBand(k,end===0?0:1,bandXi)
          joints[jOff+j]=addPoint(px,py,pz)
        }
      }
      const plans=diskGapPlans[d]
      for(let l=0;l<row.length;l++){
        const port=row[l],next=row[(l+1)%row.length],jOff=port*(cols+1),slA=bSlope[port],slB=bSlope[next]
        for(let j=0;j<=cols;j++){ringSlope[rPtr]=slA; ringBuf[rPtr++]=joints[jOff+j]}
        const plan=plans[l], pAIdx=joints[jOff+cols], pBIdx=joints[next*(cols+1)], pA3=pAIdx*3, pB3=pBIdx*3
        const pAx=positions[pA3],pAy=positions[pA3+1],pAz=positions[pA3+2],pBx=positions[pB3],pBy=positions[pB3+1],pBz=positions[pB3+2]
        const [tAx,tAy,tAz]=portCornerTangent(port,true), [tBx,tBy,tBz]=portCornerTangent(next,false)
        let prev=pAIdx
        if(plan.mode===1){
          const Phi=plan.thetaB-plan.thetaA
          const rMid=row.length===1?r*.92:r*Math.max(.58,1-.78*waistFactor*Math.sin(Math.min(Phi*.5,Math.PI*.5)))
          const angR=plan.thetaA+plan.phiR, angL=plan.thetaB-plan.phiL, rJoin=.5*(r+rMid)
          const zMid=row.length===1?z:(.5*(pAz+pBz)*.6+z*.4), zSpan=row.length===1?0:(pBz-pAz)*.28
          const zR=zMid-zSpan, zL=zMid+zSpan
          const qRx=rJoin*Math.cos(angR), qRy=rJoin*Math.sin(angR), tRx=-Math.sin(angR), tRy=Math.cos(angR)
          const qLx=rJoin*Math.cos(angL), qLy=rJoin*Math.sin(angL), tLx=-Math.sin(angL), tLy=Math.cos(angL)
          const mR=.90*Math.hypot(qRx-pAx,qRy-pAy,zR-pAz), mL=.90*Math.hypot(pBx-qLx,pBy-qLy,pBz-zL)
          for(let j=1;j<=plan.fStepsR;j++){
            const u=j/plan.fStepsR, [px,py,pz]=hermite(pAx,pAy,pAz,mR*tAx,mR*tAy,mR*tAz,qRx,qRy,zR,mR*tRx,mR*tRy,0,u)
            const v=j===plan.fStepsR?addPoint(qRx,qRy,zR):addPoint(px,py,pz), omt=1-u
            ringSlope[rPtr]=slA*omt*omt; ringBuf[rPtr++]=v; addEdge(prev,v,rev); prev=v
          }
          for(let j=1;j<plan.midSteps;j++){
            const uM=j/plan.midSteps, ang=angR+(angL-angR)*uM, sM=Math.sin(Math.PI*uM), radM=rJoin+(rMid-rJoin)*sM*sM
            const saddleWave=row.length===1?0:.085*gap*sM*sM*(d===0?1:d===n-1?-1:(l&1?1:-1))
            const zArc=zR+(zL-zR)*(uM*uM*(3-2*uM))+saddleWave
            const v=addPoint(radM*Math.cos(ang),radM*Math.sin(ang),zArc)
            ringSlope[rPtr]=0; ringBuf[rPtr++]=v; addEdge(prev,v,rev); prev=v
          }
          for(let j=0;j<plan.fStepsL;j++){
            const u=j/plan.fStepsL, [px,py,pz]=hermite(qLx,qLy,zL,mL*tLx,mL*tLy,0,pBx,pBy,pBz,mL*tBx,mL*tBy,mL*tBz,u)
            const v=j===0?addPoint(qLx,qLy,zL):addPoint(px,py,pz)
            ringSlope[rPtr]=slB*u*u; ringBuf[rPtr++]=v; addEdge(prev,v,rev); prev=v
          }
        }else{
          const Phi=plan.thetaB-plan.thetaA, chord=Math.hypot(pBx-pAx,pBy-pAy,pBz-pAz)
          const mh=Math.min(1.14*chord,.78*r*Math.max(.50,Phi))
          const rWaist=r*Math.max(.55,1-waistFactor*Math.sin(Math.min(Phi*.5,Math.PI*.5)))
          const waistPull=Phi>.65?Math.min(.52,(Phi-.65)*.36):0
          for(let j=1;j<plan.steps;j++){
            const u=j/plan.steps
            let [px,py,pz]=hermite(pAx,pAy,pAz,mh*tAx,mh*tAy,mh*tAz,pBx,pBy,pBz,mh*tBx,mh*tBy,mh*tBz,u)
            if(waistPull>0){
              const ang=plan.thetaA+Phi*u, w=waistPull*Math.sin(Math.PI*u)**2
              px=px*(1-w)+rWaist*Math.cos(ang)*w; py=py*(1-w)+rWaist*Math.sin(ang)*w
            }
            const v=addPoint(px,py,pz), sBlend=u*u*(3-2*u)
            ringSlope[rPtr]=slA*(1-sBlend)+slB*sBlend; ringBuf[rPtr++]=v; addEdge(prev,v,rev); prev=v
          }
        }
        addEdge(prev,pBIdx,rev)
      }
    }
    let meanDz=0, meanSl=0
    for(let j=0;j<ringLen;j++){meanDz+=positions[ringBuf[j]*3+2]-z; meanSl+=ringSlope[j]}
    meanDz/=ringLen; meanSl/=ringLen
    const center=addPoint(0,0,z+h+meanDz*.65)
    let last=ringA, curr=ringB
    for(let k=1;k<=rings;k++){
      const u=k===rings?1:1-(1-k/rings)**1.28, u2=u*u, u3=u2*u, omt2=(1-u2)**2
      if(k===rings)curr=ringBuf
      else for(let j=0;j<ringLen;j++){
        const v=ringBuf[j]*3, rx=positions[v], ry=positions[v+1], rz=positions[v+2]
        const radRim=Math.max(1e-6,Math.hypot(rx,ry)), rTarget=(.72*r+.28*radRim)*(1-u2)+radRim*u2, sc=(rTarget*u)/radRim
        const dz=(rz-z)*u2+meanDz*.65*(1-u2), sl=ringSlope[j]*u2+meanSl*(1-u2), zDisk=z+h*omt2+(3*dz-sl)*u2+(sl-2*dz)*u3
        curr[j]=addPoint(rx*sc,ry*sc,zDisk)
      }
      for(let j=0;j<ringLen;j++){
        const b=j+1<ringLen?j+1:0
        if(k===1)addFace(center,curr[j],curr[b],-d-1,rev)
        else{addFace(last[j],curr[j],curr[b],-d-1,rev); addFace(last[j],curr[b],last[b],-d-1,rev)}
      }
      const tmp=last; last=curr; curr=tmp
    }
  }

  let bandLast=new Int32Array(cols+1), bandCurr=new Int32Array(cols+1)
  for(let k=0;k<m;k++){
    const {i,twist}=bands[k], odd=Boolean(twist&1), rev=orientation[i-1]<0, p0=2*k, p1=2*k+1, steps=bSteps[k], j0=p0*(cols+1), j1=p1*(cols+1)
    for(let l=0;l<=cols;l++)bandLast[l]=joints[j0+l]
    for(let v=1;v<=steps;v++){
      if(v===steps)for(let l=0;l<=cols;l++)bandCurr[l]=joints[j1+(odd?cols-l:l)]
      else{const u=v/steps; for(let l=0;l<=cols;l++){const [px,py,pz]=evalBand(k,u,2*l/cols-1); bandCurr[l]=addPoint(px,py,pz)}}
      for(let l=0;l<cols;l++){
        const a0=bandLast[l],b0=bandCurr[l],c0=bandCurr[l+1],d0=bandLast[l+1],a3=a0*3,b3=b0*3,c3=c0*3,d3=d0*3
        const acx=positions[c3]-positions[a3],acy=positions[c3+1]-positions[a3+1],acz=positions[c3+2]-positions[a3+2]
        const bdx=positions[d3]-positions[b3],bdy=positions[d3+1]-positions[b3+1],bdz=positions[d3+2]-positions[b3+2]
        if(acx*acx+acy*acy+acz*acz<=bdx*bdx+bdy*bdy+bdz*bdz){addFace(a0,b0,c0,k,rev);addFace(a0,c0,d0,k,rev)}
        else{addFace(a0,b0,d0,k,rev);addFace(b0,c0,d0,k,rev)}
      }
      addEdge(bandLast[0],bandCurr[0],rev); addEdge(bandCurr[cols],bandLast[cols],rev)
      const tmp=bandLast; bandLast=bandCurr; bandCurr=tmp
    }
  }
  const loops:Uint32Array[]=[]
  const loopScratch=new Uint32Array(eCount)
  for(let head=0;head<vCount;head++){
    if(nextEdge[head]<0)continue
    let a=head, len=0
    do{
      const b=nextEdge[a]
      if(b<0)throw Error('Open boundary')
      loopScratch[len++]=a; nextEdge[a]=-2; a=b
    }while(a!==head)
    loops.push(loopScratch.slice(0,len))
  }
  if(loops.length!==s.count||vPtr!==vCount||fPtr!==fCount)throw Error('Boundary check failed')
  if(fan||layout==='Drum'||layout==='Ribbon'){
    const rr=Math.max(3.75,n*gap/3.6,n*gap/(1.85*Math.PI))
    for(let a=0;a<positions.length;a+=3){
      const x=positions[a], y=positions[a+1], z=positions[a+2]
      if(fan){
        const b=z/rr
        positions[a]=(rr+x)*Math.cos(b)-rr; positions[a+1]=(rr+x)*Math.sin(b); positions[a+2]=-y
      }else if(layout==='Drum'){
        const theta=.48*z
        positions[a]=x*Math.cos(theta)-y*Math.sin(theta); positions[a+1]=x*Math.sin(theta)+y*Math.cos(theta); positions[a+2]=z*.75
      }else {positions[a]=x+.94*z; positions[a+2]=z*.57}
    }
  }
  const buildMs=performance.now()-start
  let net:Net={positions,faces,owner,loops}
  let smoothMs=0
  if(smooth){
    const ts=performance.now()
    relax(net,smooth,repulsion,tube)
    smoothMs=performance.now()-ts
  }
  let refineMs=0
  if(opts.refine){
    const tr=performance.now()
    for(let round=0;round<opts.refine;round++)net=refine(net)
    refineMs=performance.now()-tr
  }
  const totalMs=performance.now()-start
  const timings:StageTimings={parseMs:0,reduceMs:0,buildMs,smoothMs,refineMs,bufferMs:0,totalMs}
  return {...net,radius:tube,quality:q,chi:s.chi,parts:s.parts,genus:s.genus,buildTime:totalMs,timings}
}
