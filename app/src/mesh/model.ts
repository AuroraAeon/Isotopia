import type { Ribbon, Surface } from '../math/braid.ts'
import { relax, refine } from './smooth.ts'

export const layouts=['Classic','Disk-band','Domes','Circular braid','Fan','Petals','Ribbon','Drum'] as const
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
export type SurfaceInfo={n:number; bands:Ribbon[]}
export type Net={positions:Float32Array; faces:Uint32Array; loops:Uint32Array[]; owner:Int32Array}
export type Model=Net & {radius:number; quality:number; parts:number; chi:number; genus:number; buildTime:number; timings:StageTimings; surfaceInfo?:SurfaceInfo}
const tau=2*Math.PI
export const maxFaces=420000

export type DiffeoParams={
  alpha:number
  beta:number
  gamma:number
}

export type HomotopyParams={
  gapFactor:number
  diskScale:number
  domeFactor:number
  waistFactor:number
  bulgeFactor:number
  sz:number
  tiltCap:number
  waveScale:number
  zeroSlopeTwist:number
  narrowWidth:number
  domedClear:number
  planarRim:number
  diffeo:DiffeoParams
}

export type BuildOverrides={
  q?:number
  rings?:number
  diskSteps?:number[][]
  bandDiags?:Uint8Array[]
  planarDisks?:boolean
  archBoost?:number
  refineRounds?:number
  relaxPush?:number
  relaxCycles?:number
  outMeta?:{diskSteps?:number[][]; bandDiags?:Uint8Array[]; levels?:Float64Array}
}

const clamp01=(v:number)=>v<0?0:v>1?1:v
const smoother=(v:number)=>{const t=clamp01(v); return t*t*t*(10-15*t+6*t*t)}

export function normalizeLayout(raw:string):Layout{
  return raw==='Tapered'?'Disk-band':(raw as Layout)
}

export function layoutToHomotopyParams(rawLayout:Layout|string):HomotopyParams{
  const layout=normalizeLayout(String(rawLayout))
  const fan=layout==='Fan'||layout==='Petals'
  const domed=layout==='Domes'||layout==='Petals'
  const diskBand=layout==='Disk-band'
  return {
    gapFactor:domed?1.65:layout==='Circular braid'?.66:diskBand?1.42:1.38,
    diskScale:layout==='Circular braid'?.98:diskBand||layout==='Drum'||layout==='Ribbon'?.90:.85,
    domeFactor:domed?.38:layout==='Drum'?.14:diskBand||layout==='Ribbon'?0:.075,
    waistFactor:layout==='Circular braid'||diskBand?0:layout==='Drum'?.14:layout==='Ribbon'?.18:(domed||fan)?.24:.34,
    bulgeFactor:layout==='Circular braid'||diskBand?.46:layout==='Ribbon'?.64:.92,
    sz:diskBand?0:layout==='Ribbon'?.36:.48,
    tiltCap:layout==='Circular braid'||layout==='Ribbon'||diskBand?0:.15,
    waveScale:diskBand?0:1,
    zeroSlopeTwist:diskBand?1:0,
    narrowWidth:layout==='Circular braid'||layout==='Ribbon'?1:0,
    domedClear:domed?1:0,
    planarRim:diskBand?1:0,
    diffeo:{
      alpha:fan?1:0,
      beta:layout==='Drum'?1:0,
      gamma:layout==='Ribbon'?1:0,
    },
  }
}

function blendDiffeoWeight(w0:number,w1:number,s:number):number{
  if(w0>0&&w1>0)return w0+(w1-w0)*s
  if(w0>0&&w1===0)return w0*smoother(1-clamp01(s/0.55))
  if(w0===0&&w1>0)return w1*smoother(clamp01((s-0.45)/0.55))
  return 0
}

export function interpolateHomotopyParams(a:HomotopyParams,b:HomotopyParams,t:number):HomotopyParams{
  const s=smoother(t)
  const mix=(x:number,y:number)=>x+(y-x)*s
  return {
    gapFactor:mix(a.gapFactor,b.gapFactor),
    diskScale:mix(a.diskScale,b.diskScale),
    domeFactor:mix(a.domeFactor,b.domeFactor),
    waistFactor:mix(a.waistFactor,b.waistFactor),
    bulgeFactor:mix(a.bulgeFactor,b.bulgeFactor),
    sz:mix(a.sz,b.sz),
    tiltCap:mix(a.tiltCap,b.tiltCap),
    waveScale:mix(a.waveScale,b.waveScale),
    zeroSlopeTwist:mix(a.zeroSlopeTwist,b.zeroSlopeTwist),
    narrowWidth:mix(a.narrowWidth,b.narrowWidth),
    domedClear:mix(a.domedClear,b.domedClear),
    planarRim:mix(a.planarRim,b.planarRim),
    diffeo:{
      alpha:blendDiffeoWeight(a.diffeo.alpha,b.diffeo.alpha,s),
      beta:blendDiffeoWeight(a.diffeo.beta,b.diffeo.beta,s),
      gamma:blendDiffeoWeight(a.diffeo.gamma,b.diffeo.gamma,s),
    },
  }
}

export function applyDiffeo(positions:Float32Array,diffeo:DiffeoParams,rr:number):void{
  const {alpha,beta,gamma}=diffeo
  if(!(alpha>0||beta>0||gamma>0))return
  const phiRoll=(1-alpha)*(Math.PI*.5)
  const cR=Math.cos(phiRoll), sR=Math.sin(phiRoll)
  for(let a=0;a<positions.length;a+=3){
    let x=positions[a], y=positions[a+1], z=positions[a+2]
    if(gamma>0){
      x=x+0.94*gamma*z
      z=z*(1-0.43*gamma)
    }
    if(beta>0){
      const theta=0.48*beta*z
      const cT=Math.cos(theta), sT=Math.sin(theta)
      const nx=x*cT-y*sT, ny=x*sT+y*cT
      x=nx; y=ny; z=z*(1-0.25*beta)
    }
    if(alpha>0){
      const b=(z*alpha)/rr
      const halfB=0.5*b
      const sincB=Math.abs(b)<1e-4?1-(b*b)/6:Math.sin(b)/b
      const sincHalf=Math.abs(halfB)<1e-4?1-(halfB*halfB)/6:Math.sin(halfB)/halfB
      const X=x*Math.cos(b)-0.5*z*b*sincHalf*sincHalf
      const Y=z*sincB+x*Math.sin(b)
      const Z=-y
      x=X
      y=Y*cR-Z*sR
      z=Y*sR+Z*cR
    }
    positions[a]=x; positions[a+1]=y; positions[a+2]=z
  }
}

export function computeDimsForQuality(q:number,domed:boolean){
  return {
    cols:q===1?2:2*q+2,
    rings:domed?(q===1?4:4*q+2):(q===1?2:3*q+1),
    stepMul:q>=2?12+4*q:6+4*q,
  }
}

/** Helicoidal-saddle / Bennequin Disk-Band Seifert surface builder.
 * One sculpted or planar circular disk per lane, one ribbon per letter, sharing port joints by index. */
export function build(s:Surface,opts:Shape=defaults):Model {
  const layout=normalizeLayout(opts.layout as string)
  const normOpts:Shape={...opts,layout}
  return buildFrame(s,normOpts,layoutToHomotopyParams(layout),{planarDisks:layout==='Disk-band'})
}

export function buildFrame(s:Surface,opts:Shape,params:HomotopyParams,overrides?:BuildOverrides):Model {
  const start=performance.now()
  const {bands,n,orientation}=s, m=bands.length
  const layout=normalizeLayout(opts.layout as string)
  const {width,height,bow,taper,resolution,smooth,repulsion}=opts
  const refineCount=overrides?.refineRounds??opts.refine
  if(!layouts.includes(layout)||![width,height,bow,taper,resolution,smooth,repulsion,refineCount].every(Number.isFinite)||
    width<.35||width>1.55||height<.6||height>1.65||bow<.5||bow>1.6||Math.abs(taper)>.8||
    !Number.isInteger(resolution)||resolution<1||resolution>4||!Number.isInteger(smooth)||smooth<0||smooth>8||
    !Number.isInteger(refineCount)||refineCount<0||refineCount>3||repulsion<0||repulsion>3)throw Error('Invalid geometry parameters')
  const domed=params.domedClear>=0.5
  const gap=params.gapFactor*height
  const slot=tau/Math.max(m,3), phase=(m===4?Math.PI/4:0)
  const slotCap=slot*(.28+.10*Math.min(1,3/Math.max(m,3)))
  const half=Math.min(slotCap,.31*gap,.62,slot*.27*width)
  const portHalf=half+Math.min(half*.22,Math.max(0,(slotCap-half)*.5))
  const bulge=params.bulgeFactor*bow
  const incident:number[][]=Array.from({length:n},()=>[])
  for(let k=0;k<m;k++) {
    incident[bands[k].i-1].push(2*k)
    incident[bands[k].j-1].push(2*k+1)
  }
  const diskScale=m===0?1:params.diskScale
  const baseR=(d:number)=>incident[d].length===0?1:diskScale
  const levels=new Float64Array(n)
  for(let d=0;d<n;d++)levels[d]=((n-1)/2-d)*gap

  let q=overrides?.q??resolution
  const makeDims=(qq:number)=>{
    const baseDims=computeDimsForQuality(qq,domed)
    if(overrides?.rings!==undefined)return {...baseDims,rings:overrides.rings}
    return baseDims
  }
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
    return 4**refineCount*fTotal
  }
  if(overrides?.q===undefined){
    while(q>1&&estimate(q)>maxFaces)q--
  }
  const {cols,rings,stepMul}=makeDims(q)
  const angles=(k:number)=>phase+tau*k/Math.max(1,m)
  const sz=params.sz

  // Local angular clearance per port on its incident disk, guaranteeing >= 38% gap breathing room for smooth U-turns.
  const portLocalHalf=new Float64Array(2*m)
  const portGapNext=new Float64Array(2*m)
  for(let d=0;d<n;d++){
    const row=incident[d], rl=row.length
    if(!rl)continue
    for(let l=0;l<rl;l++){
      const port=row[l]
      if(rl===1){
        portLocalHalf[port]=.54
        portGapNext[port]=tau
      }else{
        const prevPort=row[l===0?rl-1:l-1], nextPort=row[l+1<rl?l+1:0]
        const a=angles(port>>1), prevAng=angles(prevPort>>1), nextAng=angles(nextPort>>1)
        const gapPrev=a-prevAng+(l===0?tau:0)
        const gapNext=nextAng-a+(l===rl-1?tau:0)
        portGapNext[port]=gapNext
        portLocalHalf[port]=Math.min(.54,.30*Math.min(gapPrev,gapNext))
      }
    }
  }

  const bHalfWidth=new Float64Array(m), bArch=new Float64Array(m), bSteps=new Int32Array(m)
  const bWSeam=new Float64Array(2*m), bThetaW=new Float64Array(2*m), bRSeam=new Float64Array(2*m)
  const bZSeam=new Float64Array(2*m), bSlope=new Float64Array(2*m), bTiltShare=new Float64Array(2*m)
  let tube=Math.max(1e-4,Math.min(.038,.21*half,.22*Math.max(.0001,slot-2*half)))

  const tiltCap=params.tiltCap
  const archBoost=overrides?.archBoost??0
  for(let k=0;k<m;k++){
    const {i,j,twist}=bands[k], absT=Math.abs(twist)
    const stdCap=absT===1?Math.min(.30*gap,.34*bulge,.40):Math.min(.27*gap,.30*bulge,.38)/Math.sqrt(absT)
    const narCap=Math.min(.27*gap,.30*bulge,.38)/Math.sqrt(absT)
    const widthCap=stdCap*(1-params.narrowWidth)+narCap*params.narrowWidth
    const localCap=Math.min(portLocalHalf[2*k],portLocalHalf[2*k+1])
    const halfWidthK=Math.min(Math.sin(Math.min(half,localCap*1.05)),widthCap)
    let archK=Math.max(bulge,halfWidthK*1.75,j-i>1?.88+.16*Math.min(6,j-i-1):0)+archBoost
    const stepsK=stepMul*absT+2*(j-i-1)
    const spanZ=Math.abs(levels[i-1]-levels[j-1]), dRout=Math.PI*archK
    const tanPsi0=Math.min(.48,(sz*spanZ)/Math.max(1e-4,dRout))
    const catBlend=absT===1?(1-params.narrowWidth)*(1-params.planarRim):0
    for(let end=0;end<2;end++){
      const pIdx=2*k+end, d=end===0?i-1:j-1, rDisk=baseR(d)
      const maxLocalW=rDisk*Math.sin(portLocalHalf[pIdx])
      const wBase=Math.min(rDisk*Math.sin(portHalf),maxLocalW,halfWidthK*1.08)
      const wCat=Math.max(wBase,Math.min(maxLocalW,halfWidthK*1.18,.35*rDisk))
      const wSeam=wBase*(1-catBlend)+wCat*catBlend
      const thetaW=Math.asin(Math.min(.82,Math.max(1e-4,wSeam/rDisk)))
      const tiltS=absT===1?Math.min(tiltCap,.32*portLocalHalf[pIdx]):0
      const stdFlare=Math.max(Math.min(.065*rDisk,.14*archK),wSeam*Math.sin(Math.PI*tiltS)+.02*rDisk)
      const rFlare=stdFlare*(1-params.planarRim)+(.03*rDisk)*params.planarRim
      const rSeam=rDisk*Math.cos(thetaW)+rFlare
      const dzMag=Math.min(.10*gap,(rSeam*tanPsi0)/3)
      const sigmaZ=end===0?-1:1
      bWSeam[pIdx]=wSeam; bThetaW[pIdx]=thetaW; bRSeam[pIdx]=rSeam; bZSeam[pIdx]=levels[d]+sigmaZ*dzMag
      bTiltShare[pIdx]=tiltS
    }
    // Analytically size archK so cross-disk bands clear all intermediate disks smoothly without staircase clamps.
    if(j-i>1){
      const R0=bRSeam[2*k], R1=bRSeam[2*k+1], Z0=bZSeam[2*k], Z1=bZSeam[2*k+1]
      for(let d=i;d<j-1;d++){
        const frac=Math.max(.08,Math.min(.92,(Z0-levels[d])/Math.max(1e-6,Z0-Z1)))
        // Invert z(u) = Z0 + (Z1-Z0)*(sz*u + (1-sz)*vary(u)) with 3 Newton steps
        let uD=frac
        for(let it=0;it<3;it++){
          const fU=sz*uD+(1-sz)*.5*(1-Math.cos(Math.PI*uD))-frac
          const dfU=sz+(1-sz)*.5*Math.PI*Math.sin(Math.PI*uD)
          uD=Math.max(.06,Math.min(.94,uD-fU/Math.max(1e-4,dfU)))
        }
        const varyD=.5*(1-Math.cos(Math.PI*uD)), sinD=Math.max(.22,Math.sin(Math.PI*uD))
        const needR=baseR(d)*1.12+halfWidthK+.075+archBoost*.5
        const reqArch=(needR-(R0+(R1-R0)*varyD))/sinD
        if(reqArch>archK)archK=reqArch
      }
    }
    bHalfWidth[k]=halfWidthK; bArch[k]=archK; bSteps[k]=stepsK
    const dZout=sz*Math.abs(bZSeam[2*k+1]-bZSeam[2*k]), slopeRatio=dZout/Math.max(1e-8,Math.PI*archK)
    bSlope[2*k]=-bRSeam[2*k]*slopeRatio; bSlope[2*k+1]=bRSeam[2*k+1]*slopeRatio
    tube=Math.max(1e-4,Math.min(tube,.20*halfWidthK*(1-Math.max(0,taper)),.155*gap/absT))
  }

  const h=params.domeFactor*gap
  const waistFactor=params.waistFactor

  // Singularity-free C2 band evaluator: regularized meridian ruling prevents inner-edge swallowtail cusps
  // at u=0.5, and zero-derivative port width/twist blending guarantees exact C1 port tangents.
  const evalBand=(k:number,u:number,xi:number):[number,number,number]=>{
    const {i,j,twist}=bands[k], absT=Math.abs(twist)
    const a=angles(k), co=Math.cos(a), si=Math.sin(a)
    const p0=2*k, p1=2*k+1, r0=baseR(i-1), r1=baseR(j-1)
    const R0=bRSeam[p0], R1=bRSeam[p1], Z0=bZSeam[p0], Z1=bZSeam[p1]
    const wSeam0=bWSeam[p0], wSeam1=bWSeam[p1], thetaW0=bThetaW[p0], thetaW1=bThetaW[p1]
    const halfWidthK=bHalfWidth[k], arch=bArch[k]
    const alpha=Math.PI*u, vary=(1-Math.cos(alpha))*.5, hump=Math.sin(alpha), cosA=Math.cos(alpha)
    let phiStd:number, phiZero:number
    if(absT===1){
      const d0=bTiltShare[p0], d1=bTiltShare[p1]
      phiStd=Math.PI*twist*(d0+Math.max(.1,1-d0-d1)*vary)
      phiZero=Math.PI*twist*vary
    }else{
      phiStd=Math.PI*twist*(u-Math.sin(tau*u)/(1.35*tau))
      phiZero=Math.PI*twist*(u-Math.sin(tau*u)/tau)
    }
    const phi=phiStd*(1-params.zeroSlopeTwist)+phiZero*params.zeroSlopeTwist
    const z=Z0+(Z1-Z0)*(sz*u+(1-sz)*vary)
    let r=R0+(R1-R0)*vary+arch*hump
    const run=arch*cosA+(R1-R0)*.5*hump
    const fall=(Z0-Z1)*(sz/Math.PI+(1-sz)*.5*hump)
    const runReg=.50*run
    const fallSign=Z0>=Z1?1:-1
    const fallReg=fallSign*Math.hypot(fall,.72*arch*hump)
    const length=Math.max(1e-12,Math.hypot(runReg,fallReg)), sn=Math.sin(phi)/length
    const wr=fallReg*sn, wz=runReg*sn, wt=Math.cos(phi)
    const wBlend=hump*hump, wEnd=wSeam0*(1-vary)+wSeam1*vary
    const w=(wEnd*(1-wBlend)+halfWidthK*wBlend)*(1-taper*wBlend)
    const rBaseDisk=r0+(r1-r0)*vary, thetaW=thetaW0+(thetaW1-thetaW0)*vary
    const absWr=Math.hypot(wr,1e-3)-1e-3
    const clearPad=.008*(1-params.domedClear)+.025*params.domedClear
    const minClear=rBaseDisk*Math.cos(thetaW)+w*absWr+clearPad*hump
    if(u>0&&u<1){
      const diff=r-minClear
      if(diff<.08){
        const sm=.5*(r+minClear+Math.hypot(diff,.028))-minClear
        const blend=hump*hump
        r=r*(1-blend)+(minClear+sm)*blend
      }
      if(j-i>1){
        const reach=Math.min(gap*.88,gap*.52+w+h)
        for(let d=i;d<j-1;d++){
          const dz=Math.hypot(z-levels[d],.02)
          if(dz<reach){
            const diskClear=baseR(d)*1.10+w*absWr+.06
            const sWeight=1-dz/reach, smoothWeight=sWeight*sWeight*(3-2*sWeight)
            const baseRSeam=R0+(R1-R0)*vary, targetR=baseRSeam+(diskClear-baseRSeam)*smoothWeight
            const dR=r-targetR
            if(dR<.08)r=.5*(r+targetR+Math.hypot(dR,.03))
          }
        }
      }
    }
    const offset=w*xi
    return [(r+offset*wr)*co-offset*wt*si,(r+offset*wr)*si+offset*wt*co,z+offset*wz]
  }

  type GapPlan={
    steps:number; thetaA:number; Phi:number
    rA:number; rB:number; zA:number; zB:number
    tAr:number; tAt:number; tAz:number
    tBr:number; tBt:number; tBz:number
  }
  const diskGapPlans:GapPlan[][]=new Array(n)
  let vCount=0, fCount=0, eCount=0, maxRingLen=24*q
  const diskRingLens=new Int32Array(n)
  const portCornerTangent=(port:number,isExit:boolean):[number,number,number]=>{
    const k=port>>1,end=port&1,odd=Boolean(bands[k].twist&1),eps=1e-5
    const diskXi=isExit?1:-1, bandXi=(end===1&&odd)?-diskXi:diskXi
    let dx:number,dy:number,dz:number
    if(end===0){const p0=evalBand(k,0,bandXi),p1=evalBand(k,eps,bandXi),s=isExit?-1:1; dx=s*(p1[0]-p0[0]);dy=s*(p1[1]-p0[1]);dz=s*(p1[2]-p0[2])}
    else{const p0=evalBand(k,1-eps,bandXi),p1=evalBand(k,1,bandXi),s=isExit?1:-1; dx=s*(p1[0]-p0[0]);dy=s*(p1[1]-p0[1]);dz=s*(p1[2]-p0[2])}
    const len=Math.max(1e-12,Math.hypot(dx,dy,dz))
    return [dx/len,dy/len,dz/len]
  }
  const portExitPoint=(port:number,isExit:boolean):[number,number,number]=>{
    const k=port>>1,end=port&1,odd=Boolean(bands[k].twist&1)
    const diskXi=isExit?1:-1, bandXi=(end===1&&odd)?-diskXi:diskXi
    return evalBand(k,end===0?0:1,bandXi)
  }

  for(let d=0;d<n;d++){
    const row=incident[d]
    let ringLen=0, diskEdges=0
    if(!row.length){
      ringLen=24*q; diskEdges=24*q; diskGapPlans[d]=[]
    }else{
      const plans:GapPlan[]=new Array(row.length)
      ringLen=row.length*(cols+1)
      const fixedRow=overrides?.diskSteps?.[d]
      for(let l=0;l<row.length;l++){
        const port=row[l], next=row[(l+1)%row.length]
        const [pAx,pAy,zA]=portExitPoint(port,true), [pBx,pBy,zB]=portExitPoint(next,false)
        const rA=Math.max(1e-6,Math.hypot(pAx,pAy)), rB=Math.max(1e-6,Math.hypot(pBx,pBy))
        const thetaA=Math.atan2(pAy,pAx), thetaBraw=Math.atan2(pBy,pBx)
        let Phi=((thetaBraw-thetaA)%tau+tau)%tau
        if(row.length===1&&Phi<Math.PI)Phi=tau-Phi
        if(Phi<1e-5)Phi=1e-5
        const [tAx,tAy,tAz]=portCornerTangent(port,true), [tBx,tBy,tBz]=portCornerTangent(next,false)
        const cA=Math.cos(thetaA), sA=Math.sin(thetaA), cB=Math.cos(thetaA+Phi), sB=Math.sin(thetaA+Phi)
        const tAr=tAx*cA+tAy*sA, tAt=-tAx*sA+tAy*cA
        const tBr=tBx*cB+tBy*sB, tBt=-tBx*sB+tBy*cB
        const steps=fixedRow?fixedRow[l]:Math.max(q===1?4:3*q+1,Math.ceil(Phi*(q===1?3.5:4.5*q))+q+1)
        plans[l]={steps,thetaA,Phi,rA,rB,zA,zB,tAr,tAt,tAz,tBr,tBt,tBz}
        ringLen+=steps-1; diskEdges+=steps
      }
      diskGapPlans[d]=plans
    }
    diskRingLens[d]=ringLen
    if(ringLen>maxRingLen)maxRingLen=ringLen
    vCount+=1+rings*ringLen; fCount+=(2*rings-1)*ringLen; eCount+=diskEdges
  }
  if(overrides?.outMeta){
    overrides.outMeta.diskSteps=diskGapPlans.map(pl=>pl.map(p=>p.steps))
    overrides.outMeta.levels=levels
  }
  for(let k=0;k<m;k++){const steps=bSteps[k]; vCount+=(steps-1)*(cols+1); fCount+=steps*2*cols; eCount+=2*steps}
  if(fCount*4**refineCount>maxFaces)throw RangeError('Mesh budget exceeded. Reduce refinement or shorten the word.')

  const positions=new Float32Array(vCount*3), faces=new Uint32Array(fCount*3), owner=new Int32Array(fCount)
  const nextEdge=new Int32Array(vCount).fill(-1), joints=new Int32Array(2*m*(cols+1))
  let vPtr=0, fPtr=0
  const addPoint=(x:number,y:number,z:number)=>{const idx=vPtr++,o=idx*3; positions[o]=x;positions[o+1]=y;positions[o+2]=z; return idx}
  const addFace=(a:number,b:number,c:number,tag:number,rev:boolean)=>{const o=fPtr*3; if(rev){faces[o]=a;faces[o+1]=c;faces[o+2]=b}else{faces[o]=a;faces[o+1]=b;faces[o+2]=c}; owner[fPtr++]=tag}
  const addEdge=(a:number,b:number,rev:boolean)=>{const u=rev?b:a,v=rev?a:b; if(nextEdge[u]!==-1)throw Error('Duplicate boundary arc'); nextEdge[u]=v}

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
        const plan=plans[l], pAIdx=joints[jOff+cols], pBIdx=joints[next*(cols+1)]
        const {steps,thetaA,Phi,rA,rB,zA,zB,tAr,tAt,tAz,tBr,tBt,tBz}=plan
        // Unified single-piece C-infinity cylindrical arc matching exact 3D port positions & tangents without internal splice kinks.
        const rMean=.5*(rA+rB)
        const arcSpan=Math.hypot(rMean*Phi,rB-rA,zB-zA)
        const beta=.82*Math.max(0,Phi-.72)*(1-params.planarRim)+3.4*params.planarRim
        const stdSpeed=Math.min(arcSpan*1.02,rMean*(.52+.58*Math.min(Phi,2.2)))
        const rimSpeed=Math.min(arcSpan*.45,.42*rMean)
        const speed=stdSpeed*(1-params.planarRim)+rimSpeed*params.planarRim
        const dR0=speed*tAr, dR1=speed*tBr
        const dT0=Math.max(0,Math.min(2.6*Phi,(speed*tAt)/rA))
        const dT1=Math.max(0,Math.min(2.6*Phi,(speed*tBt)/rB))
        const dZ0=speed*tAz, dZ1=speed*tBz
        const psiMid=.125*Math.exp(-.5*beta)
        const rHermMid=rMean+(dR0-dR1)*psiMid
        const rWaist=row.length===1?r*(.90*(1-params.planarRim)+1.0*params.planarRim):r*Math.max(.58,1-.74*waistFactor*Math.sin(Math.min(Phi*.5,Math.PI*.5)))
        const waistRamp=Phi>.80?Math.min(1,(Phi-.80)/1.35):0
        const extraWaist=Math.max(0,rHermMid-rWaist)*(waistRamp*waistRamp*(3-2*waistRamp))
        const waveAmp=params.waveScale*((row.length===1||Phi<1.15)?0:.082*gap*Math.min(1,(Phi-1.15)/1.25)*(d===0?1:d===n-1?-1:(l&1?1:-1)))
        let prev=pAIdx
        for(let j=1;j<steps;j++){
          const u=j/steps, om=1-u, u2=u*u, om2=om*om
          const s5=u2*u*(10-15*u+6*u2)
          const bell=16*u2*om2
          const psi0=u*om2*Math.exp(-beta*u)
          const psi1=-om*u2*Math.exp(-beta*om)
          const radU=Math.max(.26*r,rA+(rB-rA)*s5+dR0*psi0+dR1*psi1-extraWaist*bell)
          const angU=thetaA+Phi*u+(dT0-Phi)*psi0+(dT1-Phi)*psi1
          const zU=zA+(zB-zA)*s5+dZ0*psi0+dZ1*psi1+waveAmp*bell
          const v=addPoint(radU*Math.cos(angU),radU*Math.sin(angU),zU)
          ringSlope[rPtr]=(slA*(1-s5)+slB*s5)*(1-.65*bell)
          ringBuf[rPtr++]=v; addEdge(prev,v,rev); prev=v
        }
        addEdge(prev,pBIdx,rev)
      }
    }
    let meanDz=0, meanSl=0
    for(let j=0;j<ringLen;j++){meanDz+=positions[ringBuf[j]*3+2]-z; meanSl+=ringSlope[j]}
    meanDz/=ringLen; meanSl/=ringLen
    const center=addPoint(0,0,z+h+meanDz*.65)
    const diskRingVerts:Int32Array[]=new Array(rings)
    let last=ringA, curr=ringB
    for(let k=1;k<=rings;k++){
      const u=k/rings, u2=u*u, u3=u2*u, omt2=(1-u2)**2
      if(k===rings)curr=ringBuf
      else for(let j=0;j<ringLen;j++){
        const v=ringBuf[j]*3, rx=positions[v], ry=positions[v+1], rz=positions[v+2]
        const radRim=Math.max(1e-6,Math.hypot(rx,ry)), rTarget=(.72*r+.28*radRim)*(1-u2)+radRim*u2, sc=(rTarget*u)/radRim
        const dz=(rz-z)*u2+meanDz*.65*(1-u2), sl=ringSlope[j]*u2+meanSl*(1-u2), zDisk=z+h*omt2+(3*dz-sl)*u2+(sl-2*dz)*u3
        curr[j]=addPoint(rx*sc,ry*sc,zDisk)
      }
      diskRingVerts[k-1]=k===rings?ringBuf.slice(0,ringLen):curr.slice(0,ringLen)
      for(let j=0;j<ringLen;j++){
        const b=j+1<ringLen?j+1:0
        if(k===1)addFace(center,curr[j],curr[b],-d-1,rev)
        else{addFace(last[j],curr[j],curr[b],-d-1,rev); addFace(last[j],curr[b],last[b],-d-1,rev)}
      }
      const tmp=last; last=curr; curr=tmp
    }
    // Harmonic relaxation of interior disk vertices (rings 1..rings-1, plus center) eliminates radial sliver
    // triangles near inward-diving flared ports while keeping the outer boundary ring fixed.
    if(rings>=2&&row.length>0){
      const innerCount=1+(rings-1)*ringLen
      const tmpXY=new Float64Array(innerCount*3)
      for(let pass=0;pass<4;pass++){
        let cxSum=0, cySum=0, czSum=0
        const r0Verts=diskRingVerts[0]
        for(let j=0;j<ringLen;j++){
          const o=r0Verts[j]*3
          cxSum+=positions[o]; cySum+=positions[o+1]; czSum+=positions[o+2]
        }
        tmpXY[0]=cxSum/ringLen; tmpXY[1]=cySum/ringLen
        tmpXY[2]=h>1e-6?positions[center*3+2]:czSum/ringLen
        let tPtr=3
        for(let k=0;k<rings-1;k++){
          const curR=diskRingVerts[k], outerR=diskRingVerts[k+1], innerR=k>0?diskRingVerts[k-1]:null
          for(let j=0;j<ringLen;j++){
            const jp=j>0?j-1:ringLen-1, jn=j+1<ringLen?j+1:0
            const oL=curR[jp]*3, oR=curR[jn]*3, oOut=outerR[j]*3
            const oIn=innerR?innerR[j]*3:center*3
            const oDiag1=outerR[jn]*3, oDiag2=innerR?innerR[jp]*3:center*3
            // 6-neighbor harmonic stencil matching disk triangulation connectivity
            const wx=(positions[oL]+positions[oR]+positions[oOut]+positions[oIn]+.5*(positions[oDiag1]+positions[oDiag2]))/5
            const wy=(positions[oL+1]+positions[oR+1]+positions[oOut+1]+positions[oIn+1]+.5*(positions[oDiag1+1]+positions[oDiag2+1]))/5
            const wz=(positions[oL+2]+positions[oR+2]+positions[oOut+2]+positions[oIn+2]+.5*(positions[oDiag1+2]+positions[oDiag2+2]))/5
            tmpXY[tPtr++]=wx; tmpXY[tPtr++]=wy
            tmpXY[tPtr++]=h>1e-6?positions[curR[j]*3+2]*.5+wz*.5:wz
          }
        }
        positions[center*3]=tmpXY[0]; positions[center*3+1]=tmpXY[1]; positions[center*3+2]=tmpXY[2]
        tPtr=3
        for(let k=0;k<rings-1;k++){
          const curR=diskRingVerts[k]
          for(let j=0;j<ringLen;j++){
            const o=curR[j]*3
            positions[o]=tmpXY[tPtr++]; positions[o+1]=tmpXY[tPtr++]; positions[o+2]=tmpXY[tPtr++]
          }
        }
      }
    }
  }

  let bandLast=new Int32Array(cols+1), bandCurr=new Int32Array(cols+1)
  const outBandDiags=overrides?.outMeta?new Array<Uint8Array>(m):undefined
  for(let k=0;k<m;k++){
    const {i,twist}=bands[k], odd=Boolean(twist&1), rev=orientation[i-1]<0, p0=2*k, p1=2*k+1, steps=bSteps[k], j0=p0*(cols+1), j1=p1*(cols+1)
    const fixedDiag=overrides?.bandDiags?.[k]
    const diagRec=outBandDiags?(outBandDiags[k]=new Uint8Array(steps*cols)):undefined
    for(let l=0;l<=cols;l++)bandLast[l]=joints[j0+l]
    for(let v=1;v<=steps;v++){
      if(v===steps)for(let l=0;l<=cols;l++)bandCurr[l]=joints[j1+(odd?cols-l:l)]
      else{const u=v/steps; for(let l=0;l<=cols;l++){const [px,py,pz]=evalBand(k,u,2*l/cols-1); bandCurr[l]=addPoint(px,py,pz)}}
      for(let l=0;l<cols;l++){
        const a0=bandLast[l],b0=bandCurr[l],c0=bandCurr[l+1],d0=bandLast[l+1],a3=a0*3,b3=b0*3,c3=c0*3,d3=d0*3
        let useAc:boolean
        if(fixedDiag){
          useAc=Boolean(fixedDiag[(v-1)*cols+l])
        }else{
          const acx=positions[c3]-positions[a3],acy=positions[c3+1]-positions[a3+1],acz=positions[c3+2]-positions[a3+2]
          const bdx=positions[d3]-positions[b3],bdy=positions[d3+1]-positions[b3+1],bdz=positions[d3+2]-positions[b3+2]
          useAc=acx*acx+acy*acy+acz*acz<=bdx*bdx+bdy*bdy+bdz*bdz
        }
        if(diagRec)diagRec[(v-1)*cols+l]=useAc?1:0
        if(useAc){addFace(a0,b0,c0,k,rev);addFace(a0,c0,d0,k,rev)}
        else{addFace(a0,b0,d0,k,rev);addFace(b0,c0,d0,k,rev)}
      }
      addEdge(bandLast[0],bandCurr[0],rev); addEdge(bandCurr[cols],bandLast[cols],rev)
      const tmp=bandLast; bandLast=bandCurr; bandCurr=tmp
    }
  }
  if(overrides?.outMeta&&outBandDiags)overrides.outMeta.bandDiags=outBandDiags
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
  const rr=Math.max(3.75,n*gap/3.6,n*gap/(1.85*Math.PI))
  applyDiffeo(positions,params.diffeo,rr)
  const buildMs=performance.now()-start
  let net:Net={positions,faces,owner,loops}
  let smoothMs=0
  const relaxCycles=overrides?.relaxCycles??smooth
  const relaxPush=overrides?.relaxPush??repulsion
  if(relaxCycles){
    const ts=performance.now()
    relax(net,relaxCycles,relaxPush,tube,{
      planarDisks:overrides?.planarDisks,
      diskLevels:overrides?.planarDisks?levels:undefined,
    })
    smoothMs=performance.now()-ts
  }
  let refineMs=0
  if(refineCount){
    const tr=performance.now()
    for(let round=0;round<refineCount;round++)net=refine(net)
    refineMs=performance.now()-tr
  }
  const totalMs=performance.now()-start
  const timings:StageTimings={parseMs:0,reduceMs:0,buildMs,smoothMs,refineMs,bufferMs:0,totalMs}
  return {
    ...net,
    radius:tube,
    quality:q,
    chi:s.chi,
    parts:s.parts,
    genus:s.genus,
    buildTime:totalMs,
    timings,
    surfaceInfo:{n,bands:bands.map(b=>({i:b.i,j:b.j,twist:b.twist}))},
  }
}
