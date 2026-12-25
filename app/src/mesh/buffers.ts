import type { Model, StageTimings } from './model.ts'

export type Tube={vertices:Float32Array; normals:Float32Array; faces:Uint32Array; group:Uint16Array; ao:Float32Array; field:Float32Array; sides:number}
export type Geometry=Model & {tube:Tube; normals:Float32Array; ao:Float32Array; field:Float32Array; min:number[]; max:number[]; boundingRadius:number; vertexBytes:number}
const tau=Math.PI*2
const MAX_TUBE_SAMPLES=28_000

const clamp=(v:number,lo:number,hi:number)=>v<lo?lo:v>hi?hi:v

// Parallel transport avoids a Frenet singularity on straight arcs. Distribute
// the residual rotation over cumulative arc length to close the frame at the seam.
export function buffers(model:Model):Geometry {
  const t0=performance.now()
  const {positions:p,faces:f,loops,owner,radius:r,quality}=model

  let rawCount=0
  for(let l=0;l<loops.length;l++)rawCount+=loops[l].length

  const segSubs:Uint8Array[]=new Array(loops.length)
  const loopSamples=new Int32Array(loops.length)
  const minChord=Math.max(1e-6,0.5*r)
  let desiredExtra=0
  for(let l=0;l<loops.length;l++){
    const loop=loops[l], len=loop.length
    const subs=new Uint8Array(len)
    subs.fill(1)
    if(rawCount<MAX_TUBE_SAMPLES&&len>=3){
      for(let k=0;k<len;k++){
        const kPrev=k>0?k-1:len-1, kNext=k+1<len?k+1:0, kNext2=kNext+1<len?kNext+1:0
        const i0=loop[kPrev]*3, i1=loop[k]*3, i2=loop[kNext]*3, i3=loop[kNext2]*3
        const d12x=p[i2]-p[i1], d12y=p[i2+1]-p[i1+1], d12z=p[i2+2]-p[i1+2]
        const d12=Math.hypot(d12x,d12y,d12z)
        if(d12<minChord)continue
        const inv12=1/d12
        const u12x=d12x*inv12, u12y=d12y*inv12, u12z=d12z*inv12

        const d01x=p[i1]-p[i0], d01y=p[i1+1]-p[i0+1], d01z=p[i1+2]-p[i0+2]
        const d01=Math.hypot(d01x,d01y,d01z)
        let ang1=0
        if(d01>1e-12){
          const inv01=1/d01
          ang1=Math.acos(clamp((d01x*inv01)*u12x+(d01y*inv01)*u12y+(d01z*inv01)*u12z,-1,1))
        }

        const d23x=p[i3]-p[i2], d23y=p[i3+1]-p[i2+1], d23z=p[i3+2]-p[i2+2]
        const d23=Math.hypot(d23x,d23y,d23z)
        let ang2=0
        if(d23>1e-12){
          const inv23=1/d23
          ang2=Math.acos(clamp(u12x*(d23x*inv23)+u12y*(d23y*inv23)+u12z*(d23z*inv23),-1,1))
        }

        const turn=ang1>ang2?ang1:ang2
        if(turn>0.035||d12>1.15*r){
          const sub=turn>0.36||d12>3.2*r?5:turn>0.16||d12>2.2*r?4:turn>0.08||d12>1.6*r?3:2
          subs[k]=sub
          desiredExtra+=sub-1
        }
      }
    }
    segSubs[l]=subs
  }

  if(rawCount<MAX_TUBE_SAMPLES&&rawCount+desiredExtra>MAX_TUBE_SAMPLES){
    const budget=MAX_TUBE_SAMPLES-rawCount
    const scale=budget/desiredExtra
    let used=0
    for(let l=0;l<loops.length;l++){
      const subs=segSubs[l]
      for(let k=0;k<subs.length;k++){
        if(subs[k]>1){
          const extra=Math.floor((subs[k]-1)*scale)
          subs[k]=1+extra
          used+=extra
        }
      }
    }
    if(used<budget){
      for(let l=0;l<loops.length&&used<budget;l++){
        const subs=segSubs[l]
        for(let k=0;k<subs.length&&used<budget;k++){
          if(subs[k]>1&&subs[k]<5){subs[k]++; used++}
        }
      }
    }
  }

  let totalSamples=0, maxSampleLen=0, upsampledEdgeCount=0
  for(let l=0;l<loops.length;l++){
    const subs=segSubs[l]
    let m=0
    for(let k=0;k<subs.length;k++){
      m+=subs[k]
      if(subs[k]>1)upsampledEdgeCount++
    }
    loopSamples[l]=m
    totalSamples+=m
    if(m>maxSampleLen)maxSampleLen=m
  }

  const totalExtra=totalSamples-rawCount
  const refineSurface=rawCount<MAX_TUBE_SAMPLES&&totalExtra>0&&upsampledEdgeCount>0
  const origVertCount=p.length/3
  const origFaceCount=f.length/3
  const surfPositions=refineSurface?new Float32Array(p.length+totalExtra*3):p
  if(refineSurface)surfPositions.set(p)
  const surfLoops:Uint32Array[]=refineSurface?new Array(loops.length):loops

  // Build vertex-to-face adjacency on original mesh and apply safe B-spline knot relaxation on boundary vertices.
  let hCap=0, hMask=0
  let hU:Int32Array|undefined, hV:Uint32Array|undefined, hStart:Uint32Array|undefined, hCount:Uint8Array|undefined, hAlt:Float64Array|undefined, hOpp:Int32Array|undefined
  let vertFacesHead:Int32Array|undefined, vertFacesList:Int32Array|undefined, faceNorm:Float64Array|undefined
  const knotAlpha:Float64Array[]=new Array(loops.length)
  if(refineSurface){
    const isBoundVert=new Uint8Array(origVertCount)
    for(let l=0;l<loops.length;l++){
      const loop=loops[l]
      knotAlpha[l]=new Float64Array(loop.length)
      for(let k=0;k<loop.length;k++)isBoundVert[loop[k]]=1
    }
    vertFacesHead=new Int32Array(origVertCount+1)
    const origFaceNorm=new Float64Array(origFaceCount*3)
    for(let fi=0;fi<origFaceCount;fi++){
      const o=fi*3, a=f[o], b=f[o+1], c=f[o+2]
      const ia=isBoundVert[a], ib=isBoundVert[b], ic=isBoundVert[c]
      if(ia)vertFacesHead[a+1]++
      if(ib)vertFacesHead[b+1]++
      if(ic)vertFacesHead[c+1]++
      if(ia||ib||ic){
        const a3=a*3, b3=b*3, c3=c*3
        const abx=p[b3]-p[a3], aby=p[b3+1]-p[a3+1], abz=p[b3+2]-p[a3+2]
        const acx=p[c3]-p[a3], acy=p[c3+1]-p[a3+1], acz=p[c3+2]-p[a3+2]
        const nx=aby*acz-abz*acy, ny=abz*acx-abx*acz, nz=abx*acy-aby*acx
        const nl=Math.hypot(nx,ny,nz)
        if(nl>1e-16){const inv=1/nl; origFaceNorm[o]=nx*inv; origFaceNorm[o+1]=ny*inv; origFaceNorm[o+2]=nz*inv}
      }
    }
    for(let v=1;v<=origVertCount;v++)vertFacesHead[v]+=vertFacesHead[v-1]
    vertFacesList=new Int32Array(vertFacesHead[origVertCount])
    const cursor=vertFacesHead.slice(0,origVertCount)
    for(let fi=0;fi<origFaceCount;fi++){
      const o=fi*3, a=f[o], b=f[o+1], c=f[o+2]
      if(isBoundVert[a])vertFacesList[cursor[a]++]=fi
      if(isBoundVert[b])vertFacesList[cursor[b]++]=fi
      if(isBoundVert[c])vertFacesList[cursor[c]++]=fi
    }

    // Move each boundary knot toward its periodic cubic B-spline target (p_{k-1} + 4p_k + p_{k+1})/6
    // sequentially with altitude, non-degeneracy, and orientation guards.
    for(let l=0;l<loops.length;l++){
      const loop=loops[l], len=loop.length, alphaArr=knotAlpha[l]
      if(len<3)continue
      for(let k=0;k<len;k++){
        const kPrev=k>0?k-1:len-1, kNext=k+1<len?k+1:0
        const uVert=loop[k], u3=uVert*3
        const i0=loop[kPrev]*3, i2=loop[kNext]*3
        const p1x=p[u3], p1y=p[u3+1], p1z=p[u3+2]
        const dkx=(p[i0]+4*p1x+p[i2])/6-p1x
        const dky=(p[i0+1]+4*p1y+p[i2+1])/6-p1y
        const dkz=(p[i0+2]+4*p1z+p[i2+2])/6-p1z
        const dkLen=Math.hypot(dkx,dky,dkz)
        if(dkLen<1e-12){alphaArr[k]=1; continue}
        let minAlt=Infinity
        const hBegin=vertFacesHead[uVert], hEnd=vertFacesHead[uVert+1]
        for(let hi=hBegin;hi<hEnd;hi++){
          const fi=vertFacesList[hi], fo=fi*3
          const a=f[fo], b=f[fo+1], c=f[fo+2]
          const o1=(a===uVert?b:a)*3, o2=(c===uVert?b:c)*3
          const ex=surfPositions[o2]-surfPositions[o1], ey=surfPositions[o2+1]-surfPositions[o1+1], ez=surfPositions[o2+2]-surfPositions[o1+2]
          const ux=surfPositions[u3]-surfPositions[o1], uy=surfPositions[u3+1]-surfPositions[o1+1], uz=surfPositions[u3+2]-surfPositions[o1+2]
          const eLen=Math.hypot(ex,ey,ez)
          const cx=ey*uz-ez*uy, cy=ez*ux-ex*uz, cz=ex*uy-ey*ux
          const alt=eLen>1e-12?Math.hypot(cx,cy,cz)/eLen:0
          if(alt<minAlt)minAlt=alt
        }
        const capDist=Math.min(0.85*r,0.28*minAlt)
        let alpha=dkLen>capDist?capDist/dkLen:1
        for(let attempt=0;attempt<5;attempt++){
          if(alpha<1e-3){alpha=0; break}
          const nx=p1x+alpha*dkx, ny=p1y+alpha*dky, nz=p1z+alpha*dkz
          let ok=true
          for(let hi=hBegin;hi<hEnd;hi++){
            const fi=vertFacesList[hi], fo=fi*3
            const fa=f[fo], fb=f[fo+1], fc=f[fo+2]
            const ax=fa===uVert?nx:surfPositions[fa*3], ay=fa===uVert?ny:surfPositions[fa*3+1], az=fa===uVert?nz:surfPositions[fa*3+2]
            const bx=fb===uVert?nx:surfPositions[fb*3], by=fb===uVert?ny:surfPositions[fb*3+1], bz=fb===uVert?nz:surfPositions[fb*3+2]
            const cx=fc===uVert?nx:surfPositions[fc*3], cy=fc===uVert?ny:surfPositions[fc*3+1], cz=fc===uVert?nz:surfPositions[fc*3+2]
            const abx=bx-ax, aby=by-ay, abz=bz-az
            const acx=cx-ax, acy=cy-ay, acz=cz-az
            const fnx=aby*acz-abz*acy, fny=abz*acx-abx*acz, fnz=abx*acy-aby*acx
            const nl=Math.hypot(fnx,fny,fnz)
            if(!(nl>1e-14)){ok=false; break}
            const onx=origFaceNorm[fo], ony=origFaceNorm[fo+1], onz=origFaceNorm[fo+2]
            if(onx*onx+ony*ony+onz*onz>.5&&(fnx*onx+fny*ony+fnz*onz)<.5*nl){ok=false; break}
          }
          if(ok)break
          alpha*=.5
        }
        alphaArr[k]=alpha
        if(alpha>0){
          surfPositions[u3]=p1x+alpha*dkx
          surfPositions[u3+1]=p1y+alpha*dky
          surfPositions[u3+2]=p1z+alpha*dkz
        }
      }
    }

    // Recompute edge table, altitudes, opposite vertices, and face normals on the updated surfPositions.
    hCap=16
    while(hCap<upsampledEdgeCount*4)hCap<<=1
    hMask=hCap-1
    hU=new Int32Array(hCap).fill(-1)
    hV=new Uint32Array(hCap)
    hStart=new Uint32Array(hCap)
    hCount=new Uint8Array(hCap)
    hAlt=new Float64Array(hCap).fill(Infinity)
    hOpp=new Int32Array(hCap).fill(-1)
    for(let l=0;l<loops.length;l++){
      const loop=loops[l], len=loop.length, subs=segSubs[l]
      for(let k=0;k<len;k++){
        const sub=subs[k]
        if(sub<=1)continue
        const uVert=loop[k], vVert=loop[k+1<len?k+1:0]
        const lo=uVert<vVert?uVert:vVert, hi=uVert<vVert?vVert:uVert
        let slot=(Math.imul(lo,73856093)^Math.imul(hi,19349663))&hMask
        while(hU[slot]!==-1)slot=(slot+1)&hMask
        hU[slot]=uVert; hV[slot]=vVert; hCount[slot]=sub-1
      }
    }
    faceNorm=new Float64Array(origFaceCount*3)
    for(let fi=0;fi<origFaceCount;fi++){
      const o=fi*3, a=f[o], b=f[o+1], c=f[o+2]
      if(isBoundVert[a]||isBoundVert[b]||isBoundVert[c]){
        const a3=a*3, b3=b*3, c3=c*3
        const abx=surfPositions[b3]-surfPositions[a3], aby=surfPositions[b3+1]-surfPositions[a3+1], abz=surfPositions[b3+2]-surfPositions[a3+2]
        const acx=surfPositions[c3]-surfPositions[a3], acy=surfPositions[c3+1]-surfPositions[a3+1], acz=surfPositions[c3+2]-surfPositions[a3+2]
        const nx=aby*acz-abz*acy, ny=abz*acx-abx*acz, nz=abx*acy-aby*acx
        const nl=Math.hypot(nx,ny,nz)
        if(nl>1e-16){const inv=1/nl; faceNorm[o]=nx*inv; faceNorm[o+1]=ny*inv; faceNorm[o+2]=nz*inv}
      }
      for(let ei=0;ei<3;ei++){
        const u=ei===0?a:ei===1?b:c
        const v=ei===0?b:ei===1?c:a
        const opp=ei===0?c:ei===1?a:b
        const lo=u<v?u:v, hi=u<v?v:u
        let slot=(Math.imul(lo,73856093)^Math.imul(hi,19349663))&hMask
        while(hU[slot]!==-1&&!((hU[slot]===u&&hV[slot]===v)||(hU[slot]===v&&hV[slot]===u)))slot=(slot+1)&hMask
        if(hU[slot]===-1)continue
        const u3=u*3, v3=v*3, o3=opp*3
        const ex=surfPositions[v3]-surfPositions[u3], ey=surfPositions[v3+1]-surfPositions[u3+1], ez=surfPositions[v3+2]-surfPositions[u3+2]
        const ox=surfPositions[o3]-surfPositions[u3], oy=surfPositions[o3+1]-surfPositions[u3+1], oz=surfPositions[o3+2]-surfPositions[u3+2]
        const eLen=Math.hypot(ex,ey,ez)
        const cx=ey*oz-ez*oy, cy=ez*ox-ex*oz, cz=ex*oy-ey*ox
        const alt=eLen>1e-12?Math.hypot(cx,cy,cz)/eLen:0
        if(alt<hAlt[slot]){hAlt[slot]=alt; hOpp[slot]=opp}
      }
    }
  }

  const sides=totalSamples>36000?8:totalSamples>16000?14:Math.min(24,12+4*quality)
  const vertices=new Float32Array(3*totalSamples*sides), tubeNormals=new Float32Array(vertices.length)
  const tubeFaces=new Uint32Array(totalSamples*sides*6), group=new Uint16Array(totalSamples*sides)
  const tubeAo=new Float32Array(2*totalSamples*sides)
  const tubeField=new Float32Array(2*totalSamples*sides)
  const sine=new Float64Array(sides), cosine=new Float64Array(sides)
  for(let k=0;k<sides;k++){const a=tau*k/sides; sine[k]=Math.sin(a); cosine[k]=Math.cos(a)}

  const samplePos=new Float64Array(maxSampleLen*3)
  const sampleTan=new Float64Array(maxSampleLen*3)
  const sampleBasis=new Float64Array(maxSampleLen*3)
  const cumLen=new Float64Array(maxSampleLen+1)

  // Store global sample frames for tube AO evaluation after surface normals & surfel grid are built.
  const allSamplePos=new Float64Array(totalSamples*3)
  const allSampleR=new Float64Array(totalSamples*3)
  const allSampleV=new Float64Array(totalSamples*3)
  const allSampleVert=new Uint32Array(totalSamples)
  const allSampleFrac=new Float32Array(totalSamples)

  let offset=0, nextVertIdx=origVertCount
  for(let l=0;l<loops.length;l++){
    const loop=loops[l], len=loop.length, m=loopSamples[l], subs=segSubs[l]
    if(m===0){
      if(refineSurface)surfLoops[l]=new Uint32Array(0)
      continue
    }
    const newLoop=refineSurface?new Uint32Array(m):null
    const alphaArr=refineSurface?knotAlpha[l]:null

    let fallbackTx=0, fallbackTy=0, fallbackTz=1
    for(let k=0;k<len;k++){
      const i1=loop[k]*3, i2=loop[k+1<len?k+1:0]*3
      const dx=surfPositions[i2]-surfPositions[i1], dy=surfPositions[i2+1]-surfPositions[i1+1], dz=surfPositions[i2+2]-surfPositions[i1+2]
      const dl=Math.hypot(dx,dy,dz)
      if(dl>1e-12){
        const inv=1/dl
        fallbackTx=dx*inv; fallbackTy=dy*inv; fallbackTz=dz*inv
        break
      }
    }
    let prevTx=fallbackTx, prevTy=fallbackTy, prevTz=fallbackTz

    // Closed periodic C2 cubic B-spline upsampling with conformal surface endpoint residual blending.
    let outIdx=0
    for(let k=0;k<len;k++){
      const kPrev=k>0?k-1:len-1, kNext=k+1<len?k+1:0, kNext2=kNext+1<len?kNext+1:0
      const uVert=loop[k], vVert=loop[kNext]
      const i0=loop[kPrev]*3, i1=uVert*3, i2=vVert*3, i3=loop[kNext2]*3
      const p0x=p[i0], p0y=p[i0+1], p0z=p[i0+2]
      const p1x=p[i1], p1y=p[i1+1], p1z=p[i1+2]
      const p2x=p[i2], p2y=p[i2+1], p2z=p[i2+2]
      const p3x=p[i3], p3y=p[i3+1], p3z=p[i3+2]

      const s1x=surfPositions[i1], s1y=surfPositions[i1+1], s1z=surfPositions[i1+2]
      const s2x=surfPositions[i2], s2y=surfPositions[i2+1], s2z=surfPositions[i2+2]
      const d12x=s2x-s1x, d12y=s2y-s1y, d12z=s2z-s1z
      const d12=Math.hypot(d12x,d12y,d12z)
      const chordInv=d12>1e-12?1/d12:0
      const chordTx=d12x*chordInv, chordTy=d12y*chordInv, chordTz=d12z*chordInv

      const bk0x=(p0x+4*p1x+p2x)/6, bk0y=(p0y+4*p1y+p2y)/6, bk0z=(p0z+4*p1z+p2z)/6
      const bk1x=(p1x+4*p2x+p3x)/6, bk1y=(p1y+4*p2y+p3y)/6, bk1z=(p1z+4*p2z+p3z)/6
      const res1x=bk0x-s1x, res1y=bk0y-s1y, res1z=bk0z-s1z
      const res2x=bk1x-s2x, res2y=bk1y-s2y, res2z=bk1z-s2z
      const useSpline=refineSurface&&len>=3&&alphaArr!==null

      const sub=subs[k]
      let maxDev=Math.min(0.45*d12,1.2*r)
      let segOpp=-1
      let w1x=0, w1y=0, w1z=0, s1v=0
      let w2x=0, w2y=0, w2z=0, s2u=0
      let hInX=0, hInY=0, hInZ=0, inwardLimit=Infinity
      if(refineSurface&&sub>1){
        const lo=uVert<vVert?uVert:vVert, hi=uVert<vVert?vVert:uVert
        let slot=(Math.imul(lo,73856093)^Math.imul(hi,19349663))&hMask
        while(hU![slot]!==-1&&!((hU![slot]===uVert&&hV![slot]===vVert)||(hU![slot]===vVert&&hV![slot]===uVert)))slot=(slot+1)&hMask
        hStart![slot]=nextVertIdx
        const alt=hAlt![slot]
        segOpp=hOpp![slot]
        if(segOpp>=0){
          const o3=segOpp*3, opx=surfPositions[o3], opy=surfPositions[o3+1], opz=surfPositions[o3+2]
          const uox=opx-s1x, uoy=opy-s1y, uoz=opz-s1z
          const vox=opx-s2x, voy=opy-s2y, voz=opz-s2z
          const fnx=d12y*uoz-d12z*uoy, fny=d12z*uox-d12x*uoz, fnz=d12x*uoy-d12y*uox
          const hVx=fny*d12z-fnz*d12y, hVy=fnz*d12x-fnx*d12z, hVz=fnx*d12y-fny*d12x
          const hLen=Math.hypot(hVx,hVy,hVz)
          if(hLen>1e-16&&Number.isFinite(alt)){
            const invH=1/hLen
            hInX=hVx*invH; hInY=hVy*invH; hInZ=hVz*invH
            inwardLimit=0.42*alt
          }
          const m1x=fny*uoz-fnz*uoy, m1y=fnz*uox-fnx*uoz, m1z=fnx*uoy-fny*uox
          const l1=Math.hypot(m1x,m1y,m1z)
          if(l1>1e-16){
            const inv1=1/l1
            w1x=m1x*inv1; w1y=m1y*inv1; w1z=m1z*inv1
            s1v=d12x*w1x+d12y*w1y+d12z*w1z
            if(s1v<0){w1x=-w1x; w1y=-w1y; w1z=-w1z; s1v=-s1v}
          }
          const m2x=fny*voz-fnz*voy, m2y=fnz*vox-fnx*voz, m2z=fnx*voy-fny*vox
          const l2=Math.hypot(m2x,m2y,m2z)
          if(l2>1e-16){
            const inv2=1/l2
            w2x=m2x*inv2; w2y=m2y*inv2; w2z=m2z*inv2
            s2u=-(d12x*w2x+d12y*w2y+d12z*w2z)
            if(s2u<0){w2x=-w2x; w2y=-w2y; w2z=-w2z; s2u=-s2u}
          }
        }
      }

      let segScale=1
      if(useSpline&&sub>1){
        for(let s=1;s<sub;s++){
          const u=s/sub
          const u2=u*u, u3=u2*u, om=1-u, om2=om*om, om3=om2*om
          const b0=om3/6
          const b1=(3*u3-6*u2+4)/6
          const b2=(-3*u3+3*u2+3*u+1)/6
          const b3=u3/6
          const h00=om2*(1+2*u), h01=u2*(3-2*u)
          const cx=b0*p0x+b1*p1x+b2*p2x+b3*p3x-h00*res1x-h01*res2x
          const cy=b0*p0y+b1*p1y+b2*p2y+b3*p3y-h00*res1y-h01*res2y
          const cz=b0*p0z+b1*p1z+b2*p2z+b3*p3z-h00*res1z-h01*res2z
          const lx=s1x+d12x*u, ly=s1y+d12y*u, lz=s1z+d12z*u
          const dvx=cx-lx, dvy=cy-ly, dvz=cz-lz
          const devLen=Math.hypot(dvx,dvy,dvz)
          let scale=devLen>maxDev?maxDev/devLen:1
          if(scale<segScale)segScale=scale
          if(inwardLimit<Infinity){
            const dIn=dvx*hInX+dvy*hInY+dvz*hInZ
            if(dIn>inwardLimit){
              const lim=inwardLimit/dIn
              if(lim<segScale)segScale=lim
            }
          }
          if(segScale>0){
            if(s1v>1e-12){
              const dW1=dvx*w1x+dvy*w1y+dvz*w1z
              if(dW1<-1e-15){const lim=0.78*u*s1v/(-dW1); if(lim<segScale)segScale=lim}
            }
            if(s2u>1e-12){
              const dW2=dvx*w2x+dvy*w2y+dvz*w2z
              if(dW2<-1e-15){const lim=0.78*(1-u)*s2u/(-dW2); if(lim<segScale)segScale=lim}
            }
            for(let pass=0;pass<2;pass++){
              const endV=pass===0?uVert:vVert
              const hEnd=vertFacesHead![endV+1]
              for(let hi=vertFacesHead![endV];hi<hEnd;hi++){
                const fi=vertFacesList![hi], fo=fi*3
                const fa=f[fo], fb=f[fo+1], fc=f[fo+2]
                if((fa===uVert||fb===uVert||fc===uVert)&&(fa===vVert||fb===vVert||fc===vVert))continue
                const nx=faceNorm![fo], ny=faceNorm![fo+1], nz=faceNorm![fo+2]
                const dN=dvx*nx+dvy*ny+dvz*nz
                if(Math.abs(dN)<=1e-15)continue
                const sL=(pass===0?u:-(1-u))*(d12x*nx+d12y*ny+d12z*nz)
                if(sL*dN>=0||Math.abs(sL)<=1e-10)continue
                const tHit=-sL/dN
                if(tHit>=segScale)continue
                const hx=lx+tHit*dvx, hy=ly+tHit*dvy, hz=lz+tHit*dvz
                const a3=fa*3, b3=fb*3, c3=fc*3
                const e1x=surfPositions[b3]-surfPositions[a3], e1y=surfPositions[b3+1]-surfPositions[a3+1], e1z=surfPositions[b3+2]-surfPositions[a3+2]
                const e2x=surfPositions[c3]-surfPositions[a3], e2y=surfPositions[c3+1]-surfPositions[a3+1], e2z=surfPositions[c3+2]-surfPositions[a3+2]
                const hax=hx-surfPositions[a3], hay=hy-surfPositions[a3+1], haz=hz-surfPositions[a3+2]
                const d00=e1x*e1x+e1y*e1y+e1z*e1z
                const d01=e1x*e2x+e1y*e2y+e1z*e2z
                const d11=e2x*e2x+e2y*e2y+e2z*e2z
                const d20=hax*e1x+hay*e1y+haz*e1z
                const d21=hax*e2x+hay*e2y+haz*e2z
                const denom=d00*d11-d01*d01
                if(Math.abs(denom)>1e-20){
                  const invD=1/denom
                  const uT=(d11*d20-d01*d21)*invD
                  const vT=(d00*d21-d01*d20)*invD
                  if(uT>=0&&vT>=0&&uT+vT<=1){
                    const lim=0.5*tHit
                    if(lim<segScale)segScale=lim
                  }
                }
              }
            }
          }
        }
      }

      for(let s=0;s<sub;s++){
        const u=s/sub
        const o3=outIdx*3
        let tx:number, ty:number, tz:number
        if(useSpline){
          const u2=u*u, u3=u2*u, om=1-u, om2=om*om, om3=om2*om
          const b0=om3/6
          const b1=(3*u3-6*u2+4)/6
          const b2=(-3*u3+3*u2+3*u+1)/6
          const b3=u3/6
          const db0=-om2*.5
          const db1=(3*u2-4*u)*.5
          const db2=(-3*u2+2*u+1)*.5
          const db3=u2*.5
          const h00=om2*(1+2*u), h01=u2*(3-2*u)
          tx=db0*p0x+db1*p1x+db2*p2x+db3*p3x
          ty=db0*p0y+db1*p1y+db2*p2y+db3*p3y
          tz=db0*p0z+db1*p1z+db2*p2z+db3*p3z
          if(segScale<1){
            tx=d12x+segScale*(tx-d12x)
            ty=d12y+segScale*(ty-d12y)
            tz=d12z+segScale*(tz-d12z)
          }
          if(s===0){
            samplePos[o3]=s1x; samplePos[o3+1]=s1y; samplePos[o3+2]=s1z
            newLoop![outIdx]=uVert
            allSampleVert[offset+outIdx]=uVert
          }else{
            const cx=b0*p0x+b1*p1x+b2*p2x+b3*p3x-h00*res1x-h01*res2x
            const cy=b0*p0y+b1*p1y+b2*p2y+b3*p3y-h00*res1y-h01*res2y
            const cz=b0*p0z+b1*p1z+b2*p2z+b3*p3z-h00*res1z-h01*res2z
            const lx=s1x+d12x*u, ly=s1y+d12y*u, lz=s1z+d12z*u
            const sx=segScale<1?lx+(cx-lx)*segScale:cx
            const sy=segScale<1?ly+(cy-ly)*segScale:cy
            const sz=segScale<1?lz+(cz-lz)*segScale:cz
            samplePos[o3]=sx; samplePos[o3+1]=sy; samplePos[o3+2]=sz
            const vIdx=nextVertIdx++
            const v3=vIdx*3
            surfPositions[v3]=sx; surfPositions[v3+1]=sy; surfPositions[v3+2]=sz
            newLoop![outIdx]=vIdx
            allSampleVert[offset+outIdx]=vIdx
          }
        }else{
          samplePos[o3]=s1x; samplePos[o3+1]=s1y; samplePos[o3+2]=s1z
          allSampleVert[offset+outIdx]=uVert
          tx=chordTx; ty=chordTy; tz=chordTz
        }

        const tSq=tx*tx+ty*ty+tz*tz
        if(tSq>1e-12&&Number.isFinite(tSq)){
          const invT=1/Math.sqrt(tSq)
          tx*=invT; ty*=invT; tz*=invT
        }else if(chordInv>0){
          tx=chordTx; ty=chordTy; tz=chordTz
        }else{
          tx=prevTx; ty=prevTy; tz=prevTz
        }
        sampleTan[o3]=tx; sampleTan[o3+1]=ty; sampleTan[o3+2]=tz
        prevTx=tx; prevTy=ty; prevTz=tz
        outIdx++
      }
    }
    if(newLoop)surfLoops[l]=newLoop

    // Arc-length accumulation in Float64
    cumLen[0]=0
    for(let k=1;k<=m;k++){
      const prev3=(k-1)*3, next3=(k<m?k:0)*3
      const ds=Math.hypot(samplePos[next3]-samplePos[prev3],samplePos[next3+1]-samplePos[prev3+1],samplePos[next3+2]-samplePos[prev3+2])
      cumLen[k]=cumLen[k-1]+ds
    }
    const totalLen=cumLen[m]

    // Float64 Bishop parallel transport
    let axX=sampleTan[0], axY=sampleTan[1], axZ=sampleTan[2]
    let ux=Math.abs(axX)<.85?1:0, uy=Math.abs(axX)<.85?0:1, uz=0
    const uDotA=ux*axX+uy*axY+uz*axZ
    ux-=axX*uDotA; uy-=axY*uDotA; uz-=axZ*uDotA
    {
      const ul=Math.hypot(ux,uy,uz)
      if(ul>0){const inv=1/ul; ux*=inv; uy*=inv; uz*=inv}
      else{ux=0; uy=0; uz=1}
    }
    sampleBasis[0]=ux; sampleBasis[1]=uy; sampleBasis[2]=uz

    for(let k=1;k<=m;k++){
      const t3=(k<m?k:0)*3
      const dx=sampleTan[t3], dy=sampleTan[t3+1], dz=sampleTan[t3+2]
      const rPlus1=axX*dx+axY*dy+axZ*dz+1
      let qx:number, qy:number, qz:number, qw:number
      if(rPlus1<1e-6){
        if(Math.abs(axX)>Math.abs(axZ)){qx=-axY; qy=axX; qz=0}
        else{qx=0; qy=-axZ; qz=axY}
        qw=0
        const ql=Math.hypot(qx,qy,qz); if(ql>0){const inv=1/ql; qx*=inv; qy*=inv; qz*=inv}
      }else{
        qx=axY*dz-axZ*dy; qy=axZ*dx-axX*dz; qz=axX*dy-axY*dx; qw=rPlus1
        const inv=1/Math.hypot(qx,qy,qz,qw); qx*=inv; qy*=inv; qz*=inv; qw*=inv
      }
      const ix=qw*ux+qy*uz-qz*uy, iy=qw*uy+qz*ux-qx*uz, iz=qw*uz+qx*uy-qy*ux
      const iw=-qx*ux-qy*uy-qz*uz
      ux=ix*qw-iw*qx-iy*qz+iz*qy
      uy=iy*qw-iw*qy-iz*qx+ix*qz
      uz=iz*qw-iw*qz-ix*qy+iy*qx
      const uDotD=ux*dx+uy*dy+uz*dz
      ux-=dx*uDotD; uy-=dy*uDotD; uz-=dz*uDotD
      const ul=Math.hypot(ux,uy,uz)
      if(ul>0){const inv=1/ul; ux*=inv; uy*=inv; uz*=inv}
      if(k<m){sampleBasis[t3]=ux; sampleBasis[t3+1]=uy; sampleBasis[t3+2]=uz}
      axX=dx; axY=dy; axZ=dz
    }

    const b0x=sampleBasis[0], b0y=sampleBasis[1], b0z=sampleBasis[2]
    const cx=b0y*uz-b0z*uy, cy=b0z*ux-b0x*uz, cz=b0x*uy-b0y*ux
    const correction=Math.atan2(axX*cx+axY*cy+axZ*cz, ux*b0x+uy*b0y+uz*b0z)

    for(let k=0;k<m;k++){
      const start=(offset+k)*sides, end=(offset+(k+1<m?k+1:0))*sides
      const k3=k*3, g3=(offset+k)*3
      const px=samplePos[k3], py=samplePos[k3+1], pz=samplePos[k3+2]
      const tx=sampleTan[k3], ty=sampleTan[k3+1], tz=sampleTan[k3+2]
      const bx0=sampleBasis[k3], by0=sampleBasis[k3+1], bz0=sampleBasis[k3+2]
      const frac=totalLen>1e-12?cumLen[k]/totalLen:k/m
      const ang=-correction*frac, ca=Math.cos(ang), sa=Math.sin(ang)
      const kDotB=tx*bx0+ty*by0+tz*bz0
      const cbx=ty*bz0-tz*by0, cby=tz*bx0-tx*bz0, cbz=tx*by0-ty*bx0
      const rx=bx0*ca+cbx*sa+tx*kDotB*(1-ca)
      const ry=by0*ca+cby*sa+ty*kDotB*(1-ca)
      const rz=bz0*ca+cbz*sa+tz*kDotB*(1-ca)
      let vx=ty*rz-tz*ry, vy=tz*rx-tx*rz, vz=tx*ry-ty*rx
      const vl=Math.hypot(vx,vy,vz); if(vl>0){const inv=1/vl; vx*=inv; vy*=inv; vz*=inv}
      allSamplePos[g3]=px; allSamplePos[g3+1]=py; allSamplePos[g3+2]=pz
      allSampleR[g3]=rx; allSampleR[g3+1]=ry; allSampleR[g3+2]=rz
      allSampleV[g3]=vx; allSampleV[g3+1]=vy; allSampleV[g3+2]=vz
      allSampleFrac[offset+k]=frac
      for(let j=0;j<sides;j++){
        const id=start+j, j1=j+1<sides?j+1:0
        const cj=cosine[j], sj=sine[j]
        let nx=rx*cj+vx*sj, ny=ry*cj+vy*sj, nz=rz*cj+vz*sj
        const nl=Math.hypot(nx,ny,nz); if(nl>0){const inv=1/nl; nx*=inv; ny*=inv; nz*=inv}
        const id3=id*3
        tubeNormals[id3]=nx; tubeNormals[id3+1]=ny; tubeNormals[id3+2]=nz
        vertices[id3]=px+nx*r; vertices[id3+1]=py+ny*r; vertices[id3+2]=pz+nz*r
        group[id]=l
        const fi=id*6
        tubeFaces[fi]=id; tubeFaces[fi+1]=start+j1; tubeFaces[fi+2]=end+j1
        tubeFaces[fi+3]=id; tubeFaces[fi+4]=end+j1; tubeFaces[fi+5]=end+j
      }
    }
    offset+=m
  }

  // Conformal Seifert surface boundary refinement matching the exact upsampled tube vertices
  let surfFaces=f
  let surfOwner=owner
  if(refineSurface){
    const findEdgeCount=(a:number,b:number)=>{
      const lo=a<b?a:b, hi=a<b?b:a
      let slot=(Math.imul(lo,73856093)^Math.imul(hi,19349663))&hMask
      while(hU![slot]!==-1&&!((hU![slot]===a&&hV![slot]===b)||(hU![slot]===b&&hV![slot]===a)))slot=(slot+1)&hMask
      return hU![slot]===-1?0:hCount![slot]
    }
    const fillEdgeVerts=(a:number,b:number,out:Uint32Array)=>{
      const lo=a<b?a:b, hi=a<b?b:a
      let slot=(Math.imul(lo,73856093)^Math.imul(hi,19349663))&hMask
      while(hU![slot]!==-1&&!((hU![slot]===a&&hV![slot]===b)||(hU![slot]===b&&hV![slot]===a)))slot=(slot+1)&hMask
      if(hU![slot]===-1)return 0
      const cnt=hCount![slot], first=hStart![slot]
      if(hU![slot]===a){for(let i=0;i<cnt;i++)out[i]=first+i}
      else{for(let i=0;i<cnt;i++)out[i]=first+cnt-1-i}
      return cnt
    }
    let outFaceCount=origFaceCount
    for(let fi=0;fi<origFaceCount;fi++){
      const o=fi*3, a=f[o], b=f[o+1], c=f[o+2]
      outFaceCount+=findEdgeCount(a,b)+findEdgeCount(b,c)+findEdgeCount(c,a)
    }
    surfFaces=new Uint32Array(outFaceCount*3)
    surfOwner=new Int32Array(outFaceCount)
    const e0=new Uint32Array(4), e1=new Uint32Array(4), e2=new Uint32Array(4)
    let fPtr=0
    const emit=(v0:number,v1:number,v2:number,tag:number)=>{
      const o=fPtr*3
      surfFaces[o]=v0; surfFaces[o+1]=v1; surfFaces[o+2]=v2
      surfOwner[fPtr++]=tag
    }
    for(let fi=0;fi<origFaceCount;fi++){
      const o=fi*3, a=f[o], b=f[o+1], c=f[o+2], tag=owner[fi]
      const k0=fillEdgeVerts(a,b,e0), k1=fillEdgeVerts(b,c,e1), k2=fillEdgeVerts(c,a,e2)
      const nUp=(k0>0?1:0)+(k1>0?1:0)+(k2>0?1:0)
      if(nUp===0){
        emit(a,b,c,tag)
      }else if(nUp===1){
        let v0=a, v1=b, v2=c, mArr=e0, k=k0
        if(k1>0){v0=b; v1=c; v2=a; mArr=e1; k=k1}
        else if(k2>0){v0=c; v1=a; v2=b; mArr=e2; k=k2}
        emit(v0,mArr[0],v2,tag)
        for(let i=0;i<k-1;i++)emit(mArr[i],mArr[i+1],v2,tag)
        emit(mArr[k-1],v1,v2,tag)
      }else if(nUp===2){
        let v0=a, v1=b, v2=c, mA=e0, kA=k0, mB=e1, kB=k1
        if(k0===0){v0=b; v1=c; v2=a; mA=e1; kA=k1; mB=e2; kB=k2}
        else if(k1===0){v0=c; v1=a; v2=b; mA=e2; kA=k2; mB=e0; kB=k0}
        emit(v0,mA[0],v2,tag)
        for(let i=0;i<kA-1;i++)emit(mA[i],mA[i+1],v2,tag)
        const pivot=mA[kA-1]
        emit(pivot,v1,mB[0],tag)
        for(let i=0;i<kB-1;i++)emit(pivot,mB[i],mB[i+1],tag)
        emit(pivot,mB[kB-1],v2,tag)
      }else{
        const pA=e0[0]
        emit(a,pA,e2[k2-1],tag)
        for(let i=k2-1;i>0;i--)emit(e2[i],pA,e2[i-1],tag)
        emit(e2[0],pA,c,tag)
        for(let i=0;i<k0-1;i++)emit(e0[i],e0[i+1],c,tag)
        const pivot=e0[k0-1]
        emit(pivot,b,e1[0],tag)
        for(let i=0;i<k1-1;i++)emit(pivot,e1[i],e1[i+1],tag)
        emit(pivot,e1[k1-1],c,tag)
      }
    }
  }

  // Angle-weighted surface vertex normals on the refined surface
  const surfVertCount=surfPositions.length/3
  const normals=new Float32Array(surfPositions.length)
  const isSurfBound=new Uint8Array(surfVertCount)
  for(let l=0;l<surfLoops.length;l++){
    const loop=surfLoops[l]
    for(let k=0;k<loop.length;k++)isSurfBound[loop[k]]=1
  }
  const inwardDir=new Float32Array(surfPositions.length)
  for(let i=0;i<surfFaces.length;i+=3){
    const va=surfFaces[i], vb=surfFaces[i+1], vc=surfFaces[i+2]
    const ia=va*3, ib=vb*3, ic=vc*3
    const ax=surfPositions[ia], ay=surfPositions[ia+1], az=surfPositions[ia+2]
    const bx=surfPositions[ib], by=surfPositions[ib+1], bz=surfPositions[ib+2]
    const cx=surfPositions[ic], cy=surfPositions[ic+1], cz=surfPositions[ic+2]
    const abx=bx-ax, aby=by-ay, abz=bz-az
    const acx=cx-ax, acy=cy-ay, acz=cz-az
    const dx=aby*acz-abz*acy, dy=abz*acx-abx*acz, dz=abx*acy-aby*acx
    const d2=dx*dx+dy*dy+dz*dz
    if(!(d2>1e-32))throw Error('Degenerate triangle. Reduce the twist count or change the shape.')
    const invD=1/Math.sqrt(d2)
    const nx=dx*invD, ny=dy*invD, nz=dz*invD
    const bcx=cx-bx, bcy=cy-by, bcz=cz-bz
    const lab=Math.hypot(abx,aby,abz), lac=Math.hypot(acx,acy,acz), lbc=Math.hypot(bcx,bcy,bcz)
    const angA=lab>0&&lac>0?Math.acos(clamp((abx*acx+aby*acy+abz*acz)/(lab*lac),-1,1)):0
    const angB=lab>0&&lbc>0?Math.acos(clamp(-(abx*bcx+aby*bcy+abz*bcz)/(lab*lbc),-1,1)):0
    const angC=lac>0&&lbc>0?Math.acos(clamp((acx*bcx+acy*bcy+acz*bcz)/(lac*lbc),-1,1)):0
    normals[ia]+=nx*angA; normals[ia+1]+=ny*angA; normals[ia+2]+=nz*angA
    normals[ib]+=nx*angB; normals[ib+1]+=ny*angB; normals[ib+2]+=nz*angB
    normals[ic]+=nx*angC; normals[ic+1]+=ny*angC; normals[ic+2]+=nz*angC
    if(isSurfBound[va]||isSurfBound[vb]||isSurfBound[vc]){
      const mx=(ax+bx+cx)/3, my=(ay+by+cy)/3, mz=(az+bz+cz)/3
      if(isSurfBound[va]){inwardDir[ia]+=mx-ax; inwardDir[ia+1]+=my-ay; inwardDir[ia+2]+=mz-az}
      if(isSurfBound[vb]){inwardDir[ib]+=mx-bx; inwardDir[ib+1]+=my-by; inwardDir[ib+2]+=mz-bz}
      if(isSurfBound[vc]){inwardDir[ic]+=mx-cx; inwardDir[ic+1]+=my-cy; inwardDir[ic+2]+=mz-cz}
    }
  }
  let minX=Infinity, minY=Infinity, minZ=Infinity
  let maxX=-Infinity, maxY=-Infinity, maxZ=-Infinity
  for(let i=0;i<surfPositions.length;i+=3){
    const x=surfPositions[i], y=surfPositions[i+1], z=surfPositions[i+2]
    if(x<minX)minX=x; if(x>maxX)maxX=x
    if(y<minY)minY=y; if(y>maxY)maxY=y
    if(z<minZ)minZ=z; if(z>maxZ)maxZ=z
    const nx=normals[i], ny=normals[i+1], nz=normals[i+2]
    const len=Math.hypot(nx,ny,nz)
    if(len>1e-24){const inv=1/len; normals[i]=nx*inv; normals[i+1]=ny*inv; normals[i+2]=nz*inv}
    else{normals[i]=0; normals[i+1]=0; normals[i+2]=1}
    const ix=inwardDir[i], iy=inwardDir[i+1], iz=inwardDir[i+2]
    const il=Math.hypot(ix,iy,iz)
    if(il>1e-12){const inv=1/il; inwardDir[i]=ix*inv; inwardDir[i+1]=iy*inv; inwardDir[i+2]=iz*inv}
    else{inwardDir[i]=0; inwardDir[i+1]=0; inwardDir[i+2]=0}
  }
  if(!Number.isFinite(minX*minX+minY*minY+minZ*minZ+maxX*maxX+maxY*maxY+maxZ*maxZ))throw Error('Non-finite coordinates')
  const midX=(minX+maxX)*.5, midY=(minY+maxY)*.5, midZ=(minZ+maxZ)*.5
  let sq=0
  for(let i=0;i<surfPositions.length;i+=3){
    const dx=surfPositions[i]-midX, dy=surfPositions[i+1]-midY, dz=surfPositions[i+2]-midZ
    const d2=dx*dx+dy*dy+dz*dz
    if(d2>sq)sq=d2
  }
  const boundingRadius=Math.sqrt(sq)+r*1.4

  // Intrinsic topological surface field: harmonic distance from boundary (x) and smoothed mean curvature magnitude (y).
  const surfField=new Float32Array(surfVertCount*2)
  const heavy=(surfVertCount+totalSamples*sides)>30_000
  {
    const vTriCount=new Uint32Array(surfVertCount)
    const vCurv=new Float32Array(surfVertCount)
    const uBuf=new Float32Array(surfVertCount)
    const uAcc=new Float32Array(surfVertCount)
    for(let i=0;i<surfFaces.length;i+=3){
      const a=surfFaces[i], b=surfFaces[i+1], c=surfFaces[i+2]
      const ia=a*3, ib=b*3, ic=c*3
      vTriCount[a]++; vTriCount[b]++; vTriCount[c]++
      const nax=normals[ia], nay=normals[ia+1], naz=normals[ia+2]
      const nbx=normals[ib], nby=normals[ib+1], nbz=normals[ib+2]
      const ncx=normals[ic], ncy=normals[ic+1], ncz=normals[ic+2]
      const dn2=(nax-nbx)*(nax-nbx)+(nay-nby)*(nay-nby)+(naz-nbz)*(naz-nbz)+
        (nbx-ncx)*(nbx-ncx)+(nby-ncy)*(nby-ncy)+(nbz-ncz)*(nbz-ncz)+
        (ncx-nax)*(ncx-nax)+(ncy-nay)*(ncy-nay)+(ncz-naz)*(ncz-naz)
      const pax=surfPositions[ia], pay=surfPositions[ia+1], paz=surfPositions[ia+2]
      const pbx=surfPositions[ib], pby=surfPositions[ib+1], pbz=surfPositions[ib+2]
      const pcx=surfPositions[ic], pcy=surfPositions[ic+1], pcz=surfPositions[ic+2]
      const el2=(pax-pbx)*(pax-pbx)+(pay-pby)*(pay-pby)+(paz-pbz)*(paz-pbz)+
        (pbx-pcx)*(pbx-pcx)+(pby-pcy)*(pby-pcy)+(pbz-pcz)*(pbz-pcz)+
        (pcx-pax)*(pcx-pax)+(pcy-pay)*(pcy-pay)+(pcz-paz)*(pcz-paz)
      const triCurv=Math.sqrt(dn2/Math.max(1e-10,el2))
      vCurv[a]+=triCurv; vCurv[b]+=triCurv; vCurv[c]+=triCurv
    }
    for(let v=0;v<surfVertCount;v++){
      const cnt=vTriCount[v]
      vCurv[v]=cnt>0?vCurv[v]/cnt:0
      uBuf[v]=isSurfBound[v]?0:1
    }
    const fieldPasses=heavy?4:surfVertCount>8000?8:14
    for(let pass=0;pass<fieldPasses;pass++){
      uAcc.fill(0)
      for(let i=0;i<surfFaces.length;i+=3){
        const a=surfFaces[i], b=surfFaces[i+1], c=surfFaces[i+2]
        const ua=uBuf[a], ub=uBuf[b], uc=uBuf[c]
        uAcc[a]+=ub+uc; uAcc[b]+=ua+uc; uAcc[c]+=ua+ub
      }
      for(let v=0;v<surfVertCount;v++){
        if(isSurfBound[v])uBuf[v]=0
        else{
          const d2=vTriCount[v]*2
          uBuf[v]=d2>0?uAcc[v]/d2+1:0
        }
      }
    }
    uAcc.fill(0)
    for(let i=0;i<surfFaces.length;i+=3){
      const a=surfFaces[i], b=surfFaces[i+1], c=surfFaces[i+2]
      const ca=vCurv[a], cb=vCurv[b], cc=vCurv[c]
      uAcc[a]+=cb+cc; uAcc[b]+=ca+cc; uAcc[c]+=ca+cb
    }
    let maxU=1e-6
    for(let v=0;v<surfVertCount;v++){
      const d2=vTriCount[v]*2
      if(d2>0)vCurv[v]=0.5*vCurv[v]+0.5*(uAcc[v]/d2)
      if(uBuf[v]>maxU)maxU=uBuf[v]
    }
    for(let v=0;v<surfVertCount;v++){
      const v2=v*2
      surfField[v2]=isSurfBound[v]?0:Math.pow(clamp(uBuf[v]/maxU,0,1),0.65)
      surfField[v2+1]=clamp(1-Math.exp(-0.48*vCurv[v]*boundingRadius),0,1)
    }
  }

  // Density-invariant two-sided 3D ambient occlusion via spatial-grid area-weighted surfels.
  const surfAo=new Float32Array(surfVertCount*2)
  const dim=heavy?5:6
  const maxCells=dim*dim*dim
  const spanX=Math.max(1e-4,maxX-minX), spanY=Math.max(1e-4,maxY-minY), spanZ=Math.max(1e-4,maxZ-minZ)
  const invSpanX=dim/spanX, invSpanY=dim/spanY, invSpanZ=dim/spanZ
  const cellCx=new Float64Array(maxCells), cellCy=new Float64Array(maxCells), cellCz=new Float64Array(maxCells)
  const cellArea=new Float64Array(maxCells)
  for(let i=0;i<surfFaces.length;i+=3){
    const ia=surfFaces[i]*3, ib=surfFaces[i+1]*3, ic=surfFaces[i+2]*3
    const ax=surfPositions[ia], ay=surfPositions[ia+1], az=surfPositions[ia+2]
    const abx=surfPositions[ib]-ax, aby=surfPositions[ib+1]-ay, abz=surfPositions[ib+2]-az
    const acx=surfPositions[ic]-ax, acy=surfPositions[ic+1]-ay, acz=surfPositions[ic+2]-az
    const cx=aby*acz-abz*acy, cy=abz*acx-abx*acz, cz=abx*acy-aby*acx
    const area=0.5*Math.hypot(cx,cy,cz)
    if(!(area>0))continue
    const mx=(ax+surfPositions[ib]+surfPositions[ic])/3
    const my=(ay+surfPositions[ib+1]+surfPositions[ic+1])/3
    const mz=(az+surfPositions[ib+2]+surfPositions[ic+2])/3
    let ix=Math.floor((mx-minX)*invSpanX); if(ix<0)ix=0; else if(ix>=dim)ix=dim-1
    let iy=Math.floor((my-minY)*invSpanY); if(iy<0)iy=0; else if(iy>=dim)iy=dim-1
    let iz=Math.floor((mz-minZ)*invSpanZ); if(iz<0)iz=0; else if(iz>=dim)iz=dim-1
    const cIdx=ix+dim*(iy+dim*iz)
    cellCx[cIdx]+=mx*area; cellCy[cIdx]+=my*area; cellCz[cIdx]+=mz*area
    cellArea[cIdx]+=area
  }
  let surfelCount=0
  for(let c=0;c<maxCells;c++)if(cellArea[c]>0)surfelCount++
  const sX=new Float32Array(surfelCount), sY=new Float32Array(surfelCount), sZ=new Float32Array(surfelCount), sA=new Float32Array(surfelCount)
  let sPtr=0
  for(let c=0;c<maxCells;c++){
    const a=cellArea[c]
    if(!(a>0))continue
    const invA=1/a
    sX[sPtr]=cellCx[c]*invA; sY[sPtr]=cellCy[c]*invA; sZ[sPtr]=cellCz[c]*invA; sA[sPtr]=a
    sPtr++
  }

  const rAo=Math.max(0.1,0.62*boundingRadius), rAo2=rAo*rAo, invRAo=1/rAo
  const minDist=1.5*r, minDist2=minDist*minDist
  const invPi=1/Math.PI
  for(let v=0;v<surfVertCount;v++){
    const v3=v*3, v2=v*2
    const px=surfPositions[v3], py=surfPositions[v3+1], pz=surfPositions[v3+2]
    const nx=normals[v3], ny=normals[v3+1], nz=normals[v3+2]
    let occF=0, occB=0
    if(isSurfBound[v]){occF=0.08; occB=0.08}
    for(let s=0;s<surfelCount;s++){
      const dx=sX[s]-px, dy=sY[s]-py, dz=sZ[s]-pz
      const d2=dx*dx+dy*dy+dz*dz
      if(d2<minDist2||d2>rAo2)continue
      const d=Math.sqrt(d2)
      const vDotN=(dx*nx+dy*ny+dz*nz)/d
      const absDot=vDotN<0?-vDotN:vDotN
      if(absDot<0.14)continue
      const sa=sA[s]
      const w=(sa/(Math.PI*d2+sa))*(1-d*invRAo)*(absDot-0.14)/0.86
      if(vDotN>0)occF+=w; else occB+=w
    }
    surfAo[v2]=clamp(Math.exp(-1.15*occF),0.40,1)
    surfAo[v2+1]=clamp(Math.exp(-1.15*occB),0.40,1)
  }

  // Tube ring AO evaluated along the 4 Bishop cardinal directions + surface-contact underside darkening.
  const evalDirAo=(px:number,py:number,pz:number,nx:number,ny:number,nz:number)=>{
    let occ=0
    for(let s=0;s<surfelCount;s++){
      const dx=sX[s]-px, dy=sY[s]-py, dz=sZ[s]-pz
      const d2=dx*dx+dy*dy+dz*dz
      if(d2<minDist2||d2>rAo2)continue
      const d=Math.sqrt(d2)
      const vDotN=(dx*nx+dy*ny+dz*nz)/d
      if(vDotN<0.08)continue
      const sa=sA[s]
      occ+=(sa*invPi/(d2+sa*invPi))*(1-d*invRAo)*(vDotN-0.08)/0.92
    }
    return clamp(Math.exp(-1.15*occ),0.40,1)
  }
  for(let k=0;k<totalSamples;k++){
    const k3=k*3
    const px=allSamplePos[k3], py=allSamplePos[k3+1], pz=allSamplePos[k3+2]
    const rx=allSampleR[k3], ry=allSampleR[k3+1], rz=allSampleR[k3+2]
    const vx=allSampleV[k3], vy=allSampleV[k3+1], vz=allSampleV[k3+2]
    const aoPR=evalDirAo(px,py,pz,rx,ry,rz)
    const aoMR=evalDirAo(px,py,pz,-rx,-ry,-rz)
    const aoPV=evalDirAo(px,py,pz,vx,vy,vz)
    const aoMV=evalDirAo(px,py,pz,-vx,-vy,-vz)
    const v3=allSampleVert[k]*3
    const inX=inwardDir[v3], inY=inwardDir[v3+1], inZ=inwardDir[v3+2]
    const base=k*sides
    for(let j=0;j<sides;j++){
      const cj=cosine[j], sj=sine[j]
      const c2=cj*cj, s2=sj*sj
      let ao=c2*(cj>=0?aoPR:aoMR)+s2*(sj>=0?aoPV:aoMV)
      const id=base+j, id3=id*3
      const dotIn=tubeNormals[id3]*inX+tubeNormals[id3+1]*inY+tubeNormals[id3+2]*inZ
      if(dotIn>0)ao*=1-0.20*dotIn*dotIn
      ao=clamp(ao,0.40,1)
      const id2=id*2
      tubeAo[id2]=ao; tubeAo[id2+1]=ao
      tubeField[id2]=allSampleFrac[k]
      tubeField[id2+1]=dotIn>0?clamp(dotIn,0,1):0
    }
  }

  let vertexBytes=surfPositions.byteLength+normals.byteLength+surfFaces.byteLength+surfOwner.byteLength+surfAo.byteLength+surfField.byteLength+
    vertices.byteLength+tubeNormals.byteLength+tubeFaces.byteLength+group.byteLength+tubeAo.byteLength+tubeField.byteLength
  for(let l=0;l<surfLoops.length;l++)vertexBytes+=surfLoops[l].byteLength
  const bufferMs=performance.now()-t0
  const baseTimings=model.timings??{parseMs:0,reduceMs:0,buildMs:model.buildTime??0,smoothMs:0,refineMs:0,bufferMs:0,totalMs:model.buildTime??0}
  const timings:StageTimings={
    ...baseTimings,
    bufferMs,
    totalMs:baseTimings.parseMs+baseTimings.reduceMs+baseTimings.buildMs+baseTimings.smoothMs+baseTimings.refineMs+bufferMs,
  }
  return {...model,positions:surfPositions,faces:surfFaces,owner:surfOwner,loops:surfLoops,normals,ao:surfAo,field:surfField,min:[minX,minY,minZ],max:[maxX,maxY,maxZ],boundingRadius,vertexBytes,timings,buildTime:timings.totalMs,tube:{vertices,faces:tubeFaces,normals:tubeNormals,group,ao:tubeAo,field:tubeField,sides}}
}
