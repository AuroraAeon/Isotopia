import type {Net} from './model.ts'

/** Exact O(L) arc-length-invariant implicit 4th-order biharmonic elastica filter on a closed 3D loop:
 * solves (I + sigma^4 (M^-1 S)^2) P_new = P_old via the complex factorization
 * P_new = Re((M - i * sigma^2 * S)^-1 M P_old) using Neumann-split Sherman-Morrison cyclic Thomas.
 * Strictly diagonally dominant for all positive edge lengths and all sigma > 0, with zero spacing bias
 * and O((sigma/R)^4) near-zero macroscopic shrinkage. */
function implicitElasticaLoop(
  p:Float32Array,
  loop:Uint32Array,
  sigma2:number,
  out:Float64Array,
  sEdge:Float64Array,
  cRe:Float64Array, cIm:Float64Array,
  qRe:Float64Array, qIm:Float64Array,
  yRe:Float64Array, yIm:Float64Array,
){
  const L=loop.length
  if(L<4||!(sigma2>0)){
    for(let k=0;k<L;k++){
      const o=loop[k]*3, k3=k*3
      out[k3]=p[o]; out[k3+1]=p[o+1]; out[k3+2]=p[o+2]
    }
    return
  }
  // Edge lengths l_k = ||P_{k+1} - P_k|| and symmetric stiffness weights w_k = sigma^2 / l_k
  let minEdge=1e-5
  let sumL=0
  for(let k=0;k<L;k++){
    const a=loop[k]*3, b=loop[k+1<L?k+1:0]*3
    const d=Math.hypot(p[b]-p[a],p[b+1]-p[a+1],p[b+2]-p[a+2])
    sEdge[k]=d>minEdge?d:minEdge
    sumL+=sEdge[k]
  }
  // Clamp stiffness ratio slightly only for extreme near-zero edges while keeping exact arc-length scaling
  const floorL=Math.max(1e-5,(sumL/L)*0.08)
  for(let k=0;k<L;k++)if(sEdge[k]<floorL)sEdge[k]=floorL

  const wLast=sigma2/sEdge[L-1] // gamma = +i * wLast, so a_0 = c_{L-1} = -i * wLast
  // Forward Thomas elimination on strictly diagonally dominant Neumann matrix A' = M - i*sigma^2*S_open.
  // Simultaneously solve A' q = u (where u_0 = +i*wLast, u_{L-1} = -i*wLast) and A' y_c = h_k * P_{c,k}.
  let invDRe=0, invDIm=0
  for(let k=0;k<L;k++){
    const lPrev=sEdge[k>0?k-1:L-1], lNext=sEdge[k]
    const h=0.5*(lPrev+lNext)
    const wPrev=k>0?sigma2/lPrev:0
    const wNext=k<L-1?sigma2/lNext:0
    // Diagonal of A': d'_k = h + i*(wPrev + wNext); subdiag a_k = -i*wPrev; superdiag c_k = -i*wNext
    let pivRe=h, pivIm=wPrev+wNext
    if(k>0){
      // piv -= a_k * c'_{k-1} = (-i*wPrev) * (cRe + i*cIm) = (wPrev*cIm) + i*(-wPrev*cRe)
      pivRe-=wPrev*cIm[k-1]
      pivIm+=wPrev*cRe[k-1]
    }
    const den=pivRe*pivRe+pivIm*pivIm
    const invDen=den>1e-30?1/den:0
    invDRe=pivRe*invDen; invDIm=-pivIm*invDen

    // c'_k = c_k / piv = (-i*wNext) * (invDRe + i*invDIm) = (wNext*invDIm) + i*(-wNext*invDRe)
    cRe[k]=wNext*invDIm
    cIm[k]=-wNext*invDRe

    // RHS for q: u_0 = +i*wLast, u_{L-1} = -i*wLast, else 0
    let rRe=0, rIm=k===0?wLast:(k===L-1?-wLast:0)
    if(k>0){
      // r -= a_k * q_{k-1} = (-i*wPrev) * (qRe + i*qIm) = (wPrev*qIm) + i*(-wPrev*qRe)
      rRe-=wPrev*qIm[k-1]
      rIm+=wPrev*qRe[k-1]
    }
    qRe[k]=rRe*invDRe-rIm*invDIm
    qIm[k]=rRe*invDIm+rIm*invDRe

    // RHS for y_x, y_y, y_z: b_k = h * P_k (purely real)
    const o=loop[k]*3, k3=k*3
    for(let ax=0;ax<3;ax++){
      let bRe=h*p[o+ax], bIm=0
      if(k>0){
        const pm=k3-3+ax
        bRe-=wPrev*yIm[pm]
        bIm+=wPrev*yRe[pm]
      }
      yRe[k3+ax]=bRe*invDRe-bIm*invDIm
      yIm[k3+ax]=bRe*invDIm+bIm*invDRe
    }
  }
  // Back-substitution for q and y_x, y_y, y_z
  for(let k=L-2;k>=0;k--){
    const cr=cRe[k], ci=cIm[k]
    const qr=qRe[k+1], qi=qIm[k+1]
    qRe[k]-=cr*qr-ci*qi
    qIm[k]-=cr*qi+ci*qr
    const k3=k*3, kn3=k3+3
    for(let ax=0;ax<3;ax++){
      const yr=yRe[kn3+ax], yi=yIm[kn3+ax]
      yRe[k3+ax]-=cr*yr-ci*yi
      yIm[k3+ax]-=cr*yi+ci*yr
    }
  }
  // Sherman-Morrison closure: denom = 1 + q_0 - q_{L-1}
  const denRe=1+qRe[0]-qRe[L-1], denIm=qIm[0]-qIm[L-1]
  const den2=denRe*denRe+denIm*denIm
  const invDen=den2>1e-30?1/den2:0
  const invSRe=denRe*invDen, invSIm=-denIm*invDen
  const last3=(L-1)*3
  for(let ax=0;ax<3;ax++){
    const numRe=yRe[ax]-yRe[last3+ax], numIm=yIm[ax]-yIm[last3+ax]
    const facRe=numRe*invSRe-numIm*invSIm
    const facIm=numRe*invSIm+numIm*invSRe
    for(let k=0;k<L;k++){
      // Re(y_k - fac * q_k) = yRe_k - (facRe * qRe_k - facIm * qIm_k)
      out[k*3+ax]=yRe[k*3+ax]-(facRe*qRe[k]-facIm*qIm[k])
    }
  }
}

export type RelaxOptions={
  planarDisks?:boolean
  diskLevels?:Float64Array
}

/** Coupled arc-length implicit biharmonic elastica boundary fairing + uniform Tutte harmonic interior relaxation.
 * Eliminates macroscopic port elbows, S-hooks, and uneven spacing bias without shrinking knot loops,
 * while smooth C2 repulsion and diffused backtracking preserve ambient isotopy and surface quality. */
export function relax(net:Net,cycles:number,push:number,radius:number,opts?:RelaxOptions):number{
 const t0=performance.now()
 const {positions:p,faces:f,loops,owner}=net,n=p.length/3
 if(!n||!f.length||cycles<=0)return 0
 const initial=p.slice(), prevP=p.slice(), stepVec=new Float32Array(p.length), delta=new Float32Array(p.length)
 const prev=new Int32Array(n).fill(-1), next=new Int32Array(n).fill(-1)
 const shortest=new Float32Array(n).fill(Infinity)
 let bCount=0, maxLoopLen=0
 for(const loop of loops){
   const len=loop.length
   bCount+=len
   if(len>maxLoopLen)maxLoopLen=len
   for(let i=0;i<len;i++){
     const v=loop[i], w=loop[i+1<len?i+1:0]
     next[v]=w; prev[w]=v
   }
 }
 const bVerts=new Uint32Array(bCount)
 let bPtr=0
 for(const loop of loops){
   bVerts.set(loop,bPtr)
   bPtr+=loop.length
 }

 const planarDisks=Boolean(opts?.planarDisks&&owner&&owner.length*3===f.length)
 const diskLevels=opts?.diskLevels
 const diskPinZ=new Uint8Array(n)
 const nearPortAtten=new Float32Array(n).fill(1)
 const vertDisk=new Int32Array(n).fill(-1)
 if(planarDisks){
   const hasBandFace=new Uint8Array(n)
   const fCount=f.length/3
   for(let fi=0;fi<fCount;fi++){
     const tag=owner[fi], o=fi*3
     for(let j=0;j<3;j++){
       const v=f[o+j]
       if(tag>=0)hasBandFace[v]=1
       else if(vertDisk[v]===-1)vertDisk[v]=-tag-1
     }
   }
   const portDist=new Int8Array(n).fill(-1)
   for(let bi=0;bi<bCount;bi++){
     const v=bVerts[bi]
     if(hasBandFace[v])portDist[v]=0
   }
   for(let hop=1;hop<=2;hop++){
     const prevDist=portDist.slice()
     for(let bi=0;bi<bCount;bi++){
       const v=bVerts[bi]
       if(portDist[v]!==-1)continue
       if(prevDist[prev[v]]===hop-1||prevDist[next[v]]===hop-1)portDist[v]=hop
     }
   }
   for(let i=0;i<n;i++){
     if(hasBandFace[i]||vertDisk[i]<0)continue
     if(prev[i]===-1){
       diskPinZ[i]=1
     }else if(portDist[i]===-1){
       diskPinZ[i]=1
     }else if(portDist[i]===1){
       nearPortAtten[i]=0.55
     }else if(portDist[i]===2){
       nearPortAtten[i]=0.25
     }
   }
 }

 // Pre-extract unique undirected interior edges and interior triangle adjacency (u, v, oppA, oppB).
 let eCap=16
 while(eCap<f.length*2)eCap<<=1
 const eMask=eCap-1
 const eLo=new Uint32Array(eCap), eHi=new Uint32Array(eCap), eUsed=new Uint8Array(eCap)
 const eU0=new Uint32Array(eCap), eV0=new Uint32Array(eCap), eOpp0=new Int32Array(eCap)
 const edgeBuf=new Uint32Array(f.length*2)
 const edgeWtBuf=new Float32Array(f.length)
 const adjBuf=new Uint32Array(f.length*2)
 let edgePtr=0, adjPtr=0
 const wtFloor=Math.max(1e-4,0.45*radius)
 for(let a=0;a<f.length;a+=3){
   for(let j=0;j<3;j++){
     const u=f[a+j], v=f[a+(j<2?j+1:0)], opp=f[a+(j===0?2:j===1?0:1)]
     const lo=u<v?u:v, hi=u<v?v:u
     let slot=(Math.imul(lo,73856093)^Math.imul(hi,19349663))&eMask
     while(eUsed[slot]&&(eLo[slot]!==lo||eHi[slot]!==hi))slot=(slot+1)&eMask
     if(eUsed[slot]){
       if(adjPtr+4<=adjBuf.length){
         adjBuf[adjPtr++]=eU0[slot]; adjBuf[adjPtr++]=eV0[slot]
         adjBuf[adjPtr++]=eOpp0[slot]; adjBuf[adjPtr++]=opp
       }
       continue
     }
     eUsed[slot]=1; eLo[slot]=lo; eHi[slot]=hi
     eU0[slot]=u; eV0[slot]=v; eOpp0[slot]=opp
     const u3=3*lo, v3=3*hi
     const d=Math.hypot(p[u3]-p[v3],p[u3+1]-p[v3+1],p[u3+2]-p[v3+2])
     if(d<shortest[lo])shortest[lo]=d
     if(d<shortest[hi])shortest[hi]=d
     if(prev[lo]===-1||prev[hi]===-1){
       edgeWtBuf[edgePtr>>1]=1/Math.hypot(d,wtFloor)
       edgeBuf[edgePtr++]=lo; edgeBuf[edgePtr++]=hi
     }
   }
 }
 const interiorEdges=edgeBuf.subarray(0,edgePtr)
 const interiorWeights=edgeWtBuf.subarray(0,edgePtr>>1)
 const adjEdges=adjBuf.subarray(0,adjPtr)

 // Scratch buffers for exact O(L) implicit biharmonic elastica solver
 const elOut=new Float64Array(maxLoopLen*3)
 const elEdge=new Float64Array(maxLoopLen)
 const elCRe=new Float64Array(maxLoopLen), elCIm=new Float64Array(maxLoopLen)
 const elQRe=new Float64Array(maxLoopLen), elQIm=new Float64Array(maxLoopLen)
 const elYRe=new Float64Array(maxLoopLen*3), elYIm=new Float64Array(maxLoopLen*3)

 const cell=Math.max(.022,Math.min(.28,6.5*radius)), invCell=1/cell, cell2=cell*cell
 let sCap=16
 while(sCap<bCount*2)sCap<<=1
 const sMask=sCap-1
 const heads=new Int32Array(sCap)
 const cellX=new Int32Array(sCap), cellY=new Int32Array(sCap), cellZ=new Int32Array(sCap)
 const chain=new Int32Array(n)
 const sumW=new Float32Array(n)
 const initNormals=new Float32Array(f.length), prevNormals=new Float32Array(f.length)
 for(let a=0;a<f.length;a+=3){
   const i0=f[a]*3, i1=f[a+1]*3, i2=f[a+2]*3
   const abx=p[i1]-p[i0], aby=p[i1+1]-p[i0+1], abz=p[i1+2]-p[i0+2]
   const acx=p[i2]-p[i0], acy=p[i2+1]-p[i0+1], acz=p[i2+2]-p[i0+2]
   initNormals[a]=aby*acz-abz*acy
   initNormals[a+1]=abz*acx-abx*acz
   initNormals[a+2]=abx*acy-aby*acx
 }
 const damp=new Float32Array(n), dampTmp=new Float32Array(n)
 const limits=new Float32Array(n)
 const stepLimits=new Float32Array(n)
 // Generous smooth displacement allowance lets macroscopic 90-degree band-to-disk elbows unbend organically
 // while C2 non-neighbor repulsion and diffused face/dihedral guards preserve ambient isotopy.
 const radiusAllowance=(push===0?4.0:5.0+.45*Math.min(push,2))*radius*(.68+.22*cycles)
 for(let i=0;i<n;i++){
   const sh=Number.isFinite(shortest[i])?shortest[i]:.05
   stepLimits[i]=Math.max(sh*.45,radius*1.45)
   limits[i]=Math.min(.64,Math.max(1.0*sh,radiusAllowance))
 }

 const stepCount=Math.min(cycles*2+2,Math.max(3,Math.floor(620000/(f.length+n))))
 // Physical elastica wavelength sigma scales gently with radius & cycles (independent of mesh resolution)
 const sigma=Math.min(.22,Math.max(.035,radius*(2.45+.34*cycles)))

 for(let step=0;step<stepCount;step++){
   // 1. Solve exact arc-length implicit biharmonic elastica on each closed boundary loop.
   delta.fill(0); sumW.fill(0)
   for(let li=0;li<loops.length;li++){
     const loop=loops[li], len=loop.length
     if(len<4)continue
     // Cap per-step elastica wavelength below the loop's tightest curvature radius so tight hairpins
     // (e.g. Ribbon, Circular braid, high-crossing knots) stay strictly in the monotone, non-contracting regime.
     let maxKappa=0
     for(let k=0;k<len;k++){
       const a=loop[k>0?k-1:len-1]*3, b=loop[k]*3, c=loop[k+1<len?k+1:0]*3
       const ax=p[b]-p[a], ay=p[b+1]-p[a+1], az=p[b+2]-p[a+2]
       const bx=p[c]-p[b], by=p[c+1]-p[b+1], bz=p[c+2]-p[b+2]
       const la=Math.hypot(ax,ay,az), lb=Math.hypot(bx,by,bz)
       if(la>1e-8&&lb>1e-8){
         const cosA=Math.max(-1,Math.min(1,(ax*bx+ay*by+az*bz)/(la*lb)))
         const kappa=2*Math.sqrt(Math.max(0,.5*(1-cosA)))/(.5*(la+lb))
         if(kappa>maxKappa)maxKappa=kappa
       }
     }
     const sigmaCap=maxKappa>1e-4?Math.max(radius*2.15,0.66/maxKappa):sigma
     const sigmaEff=sigma<sigmaCap?sigma:sigmaCap
     implicitElasticaLoop(p,loop,sigmaEff*sigmaEff,elOut,elEdge,elCRe,elCIm,elQRe,elQIm,elYRe,elYIm)
     for(let k=0;k<len;k++){
       const v=loop[k], b=v*3, k3=k*3
       const pv=prev[v]*3, nv=next[v]*3
       // Combine exact implicit elastica displacement with gentle tangential chord-length equalization.
       let dx=(elOut[k3]-p[b])*.62
       let dy=(elOut[k3+1]-p[b+1])*.62
       let dz=(elOut[k3+2]-p[b+2])*.62
       const tx=p[nv]-p[pv], ty=p[nv+1]-p[pv+1], tz=p[nv+2]-p[pv+2]
       const t2=tx*tx+ty*ty+tz*tz
       if(t2>1e-16){
         const mx=.5*(p[pv]+p[nv])-p[b], my=.5*(p[pv+1]+p[nv+1])-p[b+1], mz=.5*(p[pv+2]+p[nv+2])-p[b+2]
         const mDotT=(mx*tx+my*ty+mz*tz)/t2
         dx+=.22*tx*mDotT; dy+=.22*ty*mDotT; dz+=.22*tz*mDotT
       }
       delta[b]=dx; delta[b+1]=dy; delta[b+2]=dz
       sumW[v]=1
     }
   }

   // 2. Smooth C2 Wendland-like non-neighbor tube repulsion prevents close strands from pinching or crossing.
   if(push>0&&bCount){
     heads.fill(-1)
     for(let bi=0;bi<bCount;bi++){
       const v=bVerts[bi], b=v*3
       const cxCell=Math.floor(p[b]*invCell)|0, cyCell=Math.floor(p[b+1]*invCell)|0, czCell=Math.floor(p[b+2]*invCell)|0
       let slot=(Math.imul(cxCell,73856093)^Math.imul(cyCell,19349663)^Math.imul(czCell,83492791))&sMask
       while(heads[slot]!==-1&&(cellX[slot]!==cxCell||cellY[slot]!==cyCell||cellZ[slot]!==czCell))slot=(slot+1)&sMask
       if(heads[slot]===-1){cellX[slot]=cxCell;cellY[slot]=cyCell;cellZ[slot]=czCell}
       chain[v]=heads[slot]; heads[slot]=v
     }
     for(let bi=0;bi<bCount;bi++){
       const v=bVerts[bi], b=v*3, x=p[b], y=p[b+1], z=p[b+2]
       const pv=prev[v], nv=next[v], ppv=prev[pv], nnv=next[nv], pppv=prev[ppv], nnnv=next[nnv]
       const ix=Math.floor(x*invCell)|0, iy=Math.floor(y*invCell)|0, iz=Math.floor(z*invCell)|0
       for(let di=-1;di<=1;di++)for(let dj=-1;dj<=1;dj++)for(let dk=-1;dk<=1;dk++){
         const qx=(ix+di)|0, qy=(iy+dj)|0, qz=(iz+dk)|0
         let slot=(Math.imul(qx,73856093)^Math.imul(qy,19349663)^Math.imul(qz,83492791))&sMask
         while(heads[slot]!==-1&&(cellX[slot]!==qx||cellY[slot]!==qy||cellZ[slot]!==qz))slot=(slot+1)&sMask
         let w=heads[slot]
         for(let l=0;w>=0&&l<24;l++,w=chain[w]){
           if(w===v||w===pv||w===nv||w===nnv||w===ppv||w===pppv||w===nnnv)continue
           const w3=3*w, dx=x-p[w3], dy=y-p[w3+1], dz=z-p[w3+2], r2=dx*dx+dy*dy+dz*dz
           if(r2>=cell2||r2<1e-14)continue
           const dist=Math.sqrt(r2), q=1-dist*invCell
           const mag=.038*push*(q*q*(1+2*(1-q)))/(dist+1e-4)*cell
           delta[b]+=mag*dx; delta[b+1]+=mag*dy; delta[b+2]+=mag*dz
         }
       }
     }
   }

   // 3. Coupled fixed-weight harmonic soap-film relaxation on interior vertices.
   // Weights precomputed from initial edge lengths minimize convex Dirichlet energy so interior rows
   // stay strictly centered inside narrow tapered ribbons without collapsing onto neighboring vertices.
   for(let k=0, wi=0;k<interiorEdges.length;k+=2, wi++){
     const a=interiorEdges[k], b=interiorEdges[k+1], wt=interiorWeights[wi]
     const v=a*3, w=b*3
     const dx=p[w]-p[v], dy=p[w+1]-p[v+1], dz=p[w+2]-p[v+2]
     if(prev[a]===-1){delta[v]+=dx*wt; delta[v+1]+=dy*wt; delta[v+2]+=dz*wt; sumW[a]+=wt}
     if(prev[b]===-1){delta[w]-=dx*wt; delta[w+1]-=dy*wt; delta[w+2]-=dz*wt; sumW[b]+=wt}
   }

   prevP.set(p)
   for(let a=0;a<f.length;a+=3){
     const i0=f[a]*3, i1=f[a+1]*3, i2=f[a+2]*3
     const abx=p[i1]-p[i0], aby=p[i1+1]-p[i0+1], abz=p[i1+2]-p[i0+2]
     const acx=p[i2]-p[i0], acy=p[i2+1]-p[i0+1], acz=p[i2+2]-p[i0+2]
     prevNormals[a]=aby*acz-abz*acy
     prevNormals[a+1]=abz*acx-abx*acz
     prevNormals[a+2]=abx*acy-aby*acx
   }

   for(let i=0;i<n;i++){
     const sw=sumW[i], b=3*i
     if(!(sw>0)){stepVec[b]=0;stepVec[b+1]=0;stepVec[b+2]=0;continue}
     const isBound=prev[i]!==-1
     const stepScale=isBound?1:(.58/sw)
     let sx=delta[b]*stepScale, sy=delta[b+1]*stepScale, sz=delta[b+2]*stepScale
     if(planarDisks){
       if(diskPinZ[i])sz=0
       else if(nearPortAtten[i]<1)sz*=nearPortAtten[i]
     }
     const sLen=Math.sqrt(sx*sx+sy*sy+sz*sz)
     const sLim=stepLimits[i]
     if(sLen>1e-12){
       const sSc=sLim/Math.hypot(sLen,sLim)
       sx*=sSc; sy*=sSc; sz*=sSc
     }
     const ox=prevP[b]-initial[b], oy=prevP[b+1]-initial[b+1], oz=prevP[b+2]-initial[b+2]
     let dx=ox+sx, dy=oy+sy, dz=oz+sz
     const len=Math.sqrt(dx*dx+dy*dy+dz*dz)
     const limit=limits[i]
     if(len>limit*.70){
       const excess=len-limit*.70, span=limit*.30
       const softLen=limit*.70+span*(excess/(excess+span))
       const sc=softLen/len
       dx*=sc; dy*=sc; dz*=sc
     }
     const nx=initial[b]+dx, ny=initial[b+1]+dy
     let nz=initial[b+2]+dz
     if(planarDisks&&diskPinZ[i]){
       const dIdx=vertDisk[i]
       nz=diskLevels&&dIdx>=0&&dIdx<diskLevels.length?diskLevels[dIdx]:initial[b+2]
     }
     stepVec[b]=nx-prevP[b]; stepVec[b+1]=ny-prevP[b+1]; stepVec[b+2]=nz-prevP[b+2]
     p[b]=nx; p[b+1]=ny; p[b+2]=nz
   }

   // Diffused backtracking preserves triangle orientation and prevents dihedral folding without spiking single vertices.
   damp.fill(1)
   let clean=true
   for(let cascade=0;cascade<5;cascade++){
     let hitCount=0
     dampTmp.set(damp)
     for(let a=0;a<f.length;a+=3){
       const v0=f[a], v1=f[a+1], v2=f[a+2]
       if(damp[v0]<1e-4&&damp[v1]<1e-4&&damp[v2]<1e-4)continue
       const i0=v0*3, i1=v1*3, i2=v2*3
       const abx=p[i1]-p[i0], aby=p[i1+1]-p[i0+1], abz=p[i1+2]-p[i0+2]
       const acx=p[i2]-p[i0], acy=p[i2+1]-p[i0+1], acz=p[i2+2]-p[i0+2]
       const cx=aby*acz-abz*acy, cy=abz*acx-abx*acz, cz=abx*acy-aby*acx
       const c2=cx*cx+cy*cy+cz*cz
       let bad=!(c2>1e-28)
       if(!bad){
         const pnx=prevNormals[a], pny=prevNormals[a+1], pnz=prevNormals[a+2]
         const p2=pnx*pnx+pny*pny+pnz*pnz
         if(p2>1e-28){
           const dot=cx*pnx+cy*pny+cz*pnz
           if(dot<=0||dot*dot<0.25*c2*p2||c2<0.06*p2)bad=true
         }
         if(!bad){
           const inx=initNormals[a], iny=initNormals[a+1], inz=initNormals[a+2]
           if(inx*inx+iny*iny+inz*inz>1e-28&&(cx*inx+cy*iny+cz*inz)<=0)bad=true
         }
       }
       if(bad){
         hitCount++
         const mult=cascade>=3?0:.32
         if(dampTmp[v0]>damp[v0]*mult)dampTmp[v0]=damp[v0]*mult
         if(dampTmp[v1]>damp[v1]*mult)dampTmp[v1]=damp[v1]*mult
         if(dampTmp[v2]>damp[v2]*mult)dampTmp[v2]=damp[v2]*mult
       }
     }
     for(let k=0;k<adjEdges.length;k+=4){
       const uV=adjEdges[k], vV=adjEdges[k+1], aV=adjEdges[k+2], bV=adjEdges[k+3]
       if(damp[uV]<1e-4&&damp[vV]<1e-4&&damp[aV]<1e-4&&damp[bV]<1e-4)continue
       const u3=uV*3, v3=vV*3, a3=aV*3, b3=bV*3
       const ex=p[v3]-p[u3], ey=p[v3+1]-p[u3+1], ez=p[v3+2]-p[u3+2]
       const d1x=p[a3]-p[u3], d1y=p[a3+1]-p[u3+1], d1z=p[a3+2]-p[u3+2]
       const d2x=p[b3]-p[u3], d2y=p[b3+1]-p[u3+1], d2z=p[b3+2]-p[u3+2]
       const n1x=ey*d1z-ez*d1y, n1y=ez*d1x-ex*d1z, n1z=ex*d1y-ey*d1x
       const n2x=d2y*ez-d2z*ey, n2y=d2z*ex-d2x*ez, n2z=d2x*ey-d2y*ex
       const dot12=n1x*n2x+n1y*n2y+n1z*n2z
       if(dot12<0){
         const l1Sq=n1x*n1x+n1y*n1y+n1z*n1z
         const l2Sq=n2x*n2x+n2y*n2y+n2z*n2z
         if(l1Sq>1e-28&&l2Sq>1e-28&&dot12*dot12>0.931225*l1Sq*l2Sq){
           const pex=prevP[v3]-prevP[u3], pey=prevP[v3+1]-prevP[u3+1], pez=prevP[v3+2]-prevP[u3+2]
           const pd1x=prevP[a3]-prevP[u3], pd1y=prevP[a3+1]-prevP[u3+1], pd1z=prevP[a3+2]-prevP[u3+2]
           const pd2x=prevP[b3]-prevP[u3], pd2y=prevP[b3+1]-prevP[u3+1], pd2z=prevP[b3+2]-prevP[u3+2]
           const pn1x=pey*pd1z-pez*pd1y, pn1y=pez*pd1x-pex*pd1z, pn1z=pex*pd1y-pey*pd1x
           const pn2x=pd2y*pez-pd2z*pey, pn2y=pd2z*pex-pd2x*pez, pn2z=pd2x*pey-pd2y*pex
           const pDen=Math.hypot(pn1x,pn1y,pn1z)*Math.hypot(pn2x,pn2y,pn2z)
           const prevCos=pDen>1e-24?(pn1x*pn2x+pn1y*pn2y+pn1z*pn2z)/pDen:1
           const curCos=dot12/Math.sqrt(l1Sq*l2Sq)
           if(curCos<Math.min(-.965,prevCos-.005)){
             hitCount++
             const mult=cascade>=3?0:.32
             if(dampTmp[uV]>damp[uV]*mult)dampTmp[uV]=damp[uV]*mult
             if(dampTmp[vV]>damp[vV]*mult)dampTmp[vV]=damp[vV]*mult
             if(dampTmp[aV]>damp[aV]*mult)dampTmp[aV]=damp[aV]*mult
             if(dampTmp[bV]>damp[bV]*mult)dampTmp[bV]=damp[bV]*mult
           }
         }
       }
     }
     if(hitCount===0){clean=true;break}
     clean=false
     for(let pass=0;pass<2;pass++){
       for(let bi=0;bi<bCount;bi++){
         const v=bVerts[bi], pv=prev[v], nv=next[v]
         const floor=.5*(dampTmp[pv]<dampTmp[nv]?dampTmp[pv]:dampTmp[nv])+.25*(dampTmp[pv]+dampTmp[nv])
         if(floor<dampTmp[v])dampTmp[v]=.45*dampTmp[v]+.55*floor
       }
     }
     damp.set(dampTmp)
     for(let i=0;i<n;i++){
       const d=damp[i], b=i*3
       p[b]=prevP[b]+stepVec[b]*d
       p[b+1]=prevP[b+1]+stepVec[b+1]*d
       p[b+2]=prevP[b+2]+stepVec[b+2]*d
     }
   }
   if(!clean){
     p.set(prevP)
   }else{
     // Extra fast interior-only harmonic settle pass so soap-film interior tracks boundary smoothly
     delta.fill(0); sumW.fill(0)
     for(let k=0, wi=0;k<interiorEdges.length;k+=2, wi++){
       const a=interiorEdges[k], b=interiorEdges[k+1], wt=interiorWeights[wi]
       const v=a*3, w=b*3
       const dx=p[w]-p[v], dy=p[w+1]-p[v+1], dz=p[w+2]-p[v+2]
       if(prev[a]===-1){delta[v]+=dx*wt; delta[v+1]+=dy*wt; delta[v+2]+=dz*wt; sumW[a]+=wt}
       if(prev[b]===-1){delta[w]-=dx*wt; delta[w+1]-=dy*wt; delta[w+2]-=dz*wt; sumW[b]+=wt}
     }
     prevP.set(p)
     for(let a=0;a<f.length;a+=3){
       const i0=f[a]*3, i1=f[a+1]*3, i2=f[a+2]*3
       const abx=p[i1]-p[i0], aby=p[i1+1]-p[i0+1], abz=p[i1+2]-p[i0+2]
       const acx=p[i2]-p[i0], acy=p[i2+1]-p[i0+1], acz=p[i2+2]-p[i0+2]
       prevNormals[a]=aby*acz-abz*acy
       prevNormals[a+1]=abz*acx-abx*acz
       prevNormals[a+2]=abx*acy-aby*acx
     }
     for(let i=0;i<n;i++){
       if(prev[i]!==-1)continue
       const sw=sumW[i]
       if(!(sw>0))continue
       const b=i*3, sc=.48/sw
       p[b]+=delta[b]*sc; p[b+1]+=delta[b+1]*sc
       if(!(planarDisks&&diskPinZ[i]))p[b+2]+=delta[b+2]*sc
     }
     // Guard interior settle pass against any flip or collapse relative to post-boundary normals
     let badSettle=false
     for(let a=0;a<f.length;a+=3){
       const i0=f[a]*3, i1=f[a+1]*3, i2=f[a+2]*3
       const abx=p[i1]-p[i0], aby=p[i1+1]-p[i0+1], abz=p[i1+2]-p[i0+2]
       const acx=p[i2]-p[i0], acy=p[i2+1]-p[i0+1], acz=p[i2+2]-p[i0+2]
       const cx=aby*acz-abz*acy, cy=abz*acx-abx*acz, cz=abx*acy-aby*acx
       const c2=cx*cx+cy*cy+cz*cz
       const pnx=prevNormals[a], pny=prevNormals[a+1], pnz=prevNormals[a+2]
       const p2=pnx*pnx+pny*pny+pnz*pnz
       const dot=cx*pnx+cy*pny+cz*pnz
       const inx=initNormals[a], iny=initNormals[a+1], inz=initNormals[a+2]
       if(!(c2>1e-28)||(p2>1e-28&&(dot<=0||dot*dot<0.25*c2*p2||c2<0.06*p2))||(inx*inx+iny*iny+inz*inz>1e-28&&(cx*inx+cy*iny+cz*inz)<=0)){
         p[i0]=prevP[i0]; p[i0+1]=prevP[i0+1]; p[i0+2]=prevP[i0+2]
         p[i1]=prevP[i1]; p[i1+1]=prevP[i1+1]; p[i1+2]=prevP[i1+2]
         p[i2]=prevP[i2]; p[i2+1]=prevP[i2+1]; p[i2+2]=prevP[i2+2]
         badSettle=true
       }
     }
     if(badSettle){
       for(let a=0;a<f.length;a+=3){
         const i0=f[a]*3, i1=f[a+1]*3, i2=f[a+2]*3
         const abx=p[i1]-p[i0], aby=p[i1+1]-p[i0+1], abz=p[i1+2]-p[i0+2]
         const acx=p[i2]-p[i0], acy=p[i2+1]-p[i0+1], acz=p[i2+2]-p[i0+2]
         const cx=aby*acz-abz*acy, cy=abz*acx-abx*acz, cz=abx*acy-aby*acx
         const c2=cx*cx+cy*cy+cz*cz
         const pnx=prevNormals[a], pny=prevNormals[a+1], pnz=prevNormals[a+2]
         const p2=pnx*pnx+pny*pny+pnz*pnz
         const dot=cx*pnx+cy*pny+cz*pnz
         if(!(c2>1e-28)||(p2>1e-28&&(dot<=0||dot*dot<0.25*c2*p2))){p.set(prevP); break}
       }
     }
   }
 }
 return performance.now()-t0
}

/** Loop subdivision for triangles. Each unoriented edge has one odd vertex.
 * Subdivide boundary cycles in their original order. */
export function refine({positions:p,faces:f,loops,owner}:Net):Net {
 const n=p.length/3, boundary=loops.reduce((s,l)=>s+l.length,0)
 const oddCount=(f.length+boundary)/2
 const out=new Float32Array((n+oddCount)*3), faces=new Uint32Array(f.length*4)
 const tags=new Int32Array(owner.length*4), degree=new Uint32Array(n)
 let cap=16
 const minCap=Math.max(f.length,oddCount*2)
 while(cap<minCap)cap<<=1
 const mask=cap-1
 const edgeLo=new Uint32Array(cap), edgeHi=new Uint32Array(cap), edgeVal=new Int32Array(cap).fill(-1)
 let count=n
 const midpoint=(a:number,b:number,c:number)=>{
   const lo=a<b?a:b, hi=a<b?b:a
   let slot=(Math.imul(lo,73856093)^Math.imul(hi,19349663))&mask
   while(edgeVal[slot]!==-1&&(edgeLo[slot]!==lo||edgeHi[slot]!==hi))slot=(slot+1)&mask
   const old=edgeVal[slot]
   if(old!==-1){
     const o3=3*old, c3=3*c
     out[o3]+=.125*p[c3]; out[o3+1]+=.125*p[c3+1]; out[o3+2]+=.125*p[c3+2]
     return old
   }
   const v=count++
   edgeLo[slot]=lo; edgeHi[slot]=hi; edgeVal[slot]=v
   degree[a]++; degree[b]++
   const a3=3*a, b3=3*b, c3=3*c, v3=3*v
   out[a3]+=p[b3]; out[a3+1]+=p[b3+1]; out[a3+2]+=p[b3+2]
   out[b3]+=p[a3]; out[b3+1]+=p[a3+1]; out[b3+2]+=p[a3+2]
   out[v3]=.375*(p[a3]+p[b3])+.125*p[c3]
   out[v3+1]=.375*(p[a3+1]+p[b3+1])+.125*p[c3+1]
   out[v3+2]=.375*(p[a3+2]+p[b3+2])+.125*p[c3+2]
   return v
 }
 for(let k=0;k<f.length;k+=3){
   const a=f[k], b=f[k+1], c=f[k+2]
   const x=midpoint(a,b,c), y=midpoint(b,c,a), z=midpoint(c,a,b)
   const fo=4*k
   faces[fo]=a; faces[fo+1]=x; faces[fo+2]=z
   faces[fo+3]=x; faces[fo+4]=b; faces[fo+5]=y
   faces[fo+6]=z; faces[fo+7]=y; faces[fo+8]=c
   faces[fo+9]=x; faces[fo+10]=y; faces[fo+11]=z
   const to=4*(k/3)
   const tag=owner[k/3]
   tags[to]=tag; tags[to+1]=tag; tags[to+2]=tag; tags[to+3]=tag
 }
 if(3*count!==out.length)throw Error('Subdivision edge count mismatch')
 for(let v=0;v<n;v++){
   const m=degree[v], w=(.625-(.375+.25*Math.cos(2*Math.PI/m))**2)/m, keep=1-m*w, v3=v*3
   out[v3]=p[v3]*keep+out[v3]*w
   out[v3+1]=p[v3+1]*keep+out[v3+1]*w
   out[v3+2]=p[v3+2]*keep+out[v3+2]*w
 }
 const paths=loops.map(loop=>{
   const l=loop.length, result=new Uint32Array(l*2)
   for(let k=0;k<l;k++){
     const a=loop[k], b=loop[k+1<l?k+1:0], c=loop[(k+l-1)%l]
     const lo=a<b?a:b, hi=a<b?b:a
     let slot=(Math.imul(lo,73856093)^Math.imul(hi,19349663))&mask
     while(edgeVal[slot]!==-1&&(edgeLo[slot]!==lo||edgeHi[slot]!==hi))slot=(slot+1)&mask
     const v=edgeVal[slot]
     if(v===-1)throw Error('Subdivision boundary edge missing')
     result[2*k]=a; result[2*k+1]=v
     const v3=3*v, a3=3*a, b3=3*b, c3=3*c
     out[v3]=.5*(p[a3]+p[b3])
     out[v3+1]=.5*(p[a3+1]+p[b3+1])
     out[v3+2]=.5*(p[a3+2]+p[b3+2])
     out[a3]=.75*p[a3]+.125*(p[b3]+p[c3])
     out[a3+1]=.75*p[a3+1]+.125*(p[b3+1]+p[c3+1])
     out[a3+2]=.75*p[a3+2]+.125*(p[b3+2]+p[c3+2])
   }
   return result
 })
 return {positions:out,faces,loops:paths,owner:tags}
}
