import type {Net} from './model.ts'

/** Spring averaging on the one-ring, with a separate boundary stencil.
 * A grid limits pressure to nearby non-neighbours. The scan is bounded
 * even for clustered points. Relaxation does not certify ambient isotopy. */
export function relax(net:Net,cycles:number,push:number,radius:number):number{
 const t0=performance.now()
 const {positions:p,faces:f,loops}=net,n=p.length/3
 if(!n||!f.length)return 0
 const initial=p.slice(), prevP=p.slice(), delta=new Float32Array(p.length)
 const prev=new Int32Array(n).fill(-1), next=new Int32Array(n)
 const shortest=new Float32Array(n).fill(Infinity)
 let bCount=0
 for(const loop of loops){
   const len=loop.length
   bCount+=len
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

 // Pre-extract unique undirected edges once so each step traverses each interior edge once,
 // and record interior edge adjacency (u, v, oppA, oppB) for folded-edge reversion.
 let eCap=16
 while(eCap<f.length*2)eCap<<=1
 const eMask=eCap-1
 const eLo=new Uint32Array(eCap), eHi=new Uint32Array(eCap), eUsed=new Uint8Array(eCap)
 const eU0=new Uint32Array(eCap), eV0=new Uint32Array(eCap), eOpp0=new Int32Array(eCap)
 const edgeBuf=new Uint32Array(f.length*2)
 const adjBuf=new Uint32Array(f.length*2)
 let edgePtr=0, adjPtr=0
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
       edgeBuf[edgePtr++]=lo; edgeBuf[edgePtr++]=hi
     }
   }
 }
 const interiorEdges=edgeBuf.subarray(0,edgePtr)
 const adjEdges=adjBuf.subarray(0,adjPtr)

 const cell=Math.max(.018,Math.min(.26,6*radius)), invCell=1/cell, cell2=cell*cell
 let sCap=16
 while(sCap<bCount*2)sCap<<=1
 const sMask=sCap-1
 const heads=new Int32Array(sCap)
 const cellX=new Int32Array(sCap), cellY=new Int32Array(sCap), cellZ=new Int32Array(sCap)
 const chain=new Int32Array(n)
 const sumW=new Float32Array(n)
 const prevNormals=new Float32Array(f.length)
 const limits=new Float32Array(n)
 const stepLimits=new Float32Array(n)
 const radiusAllowance=(push===0?2.0:2.8+.35*Math.min(push,2))*radius*(.55+.12*cycles)
 for(let i=0;i<n;i++){
   const sh=shortest[i]
   stepLimits[i]=sh*.36
   limits[i]=Math.min(.26,Math.max(.46*sh,radiusAllowance))
 }

 const stepCount=Math.min(cycles*3,Math.max(2,Math.floor(900000/(f.length+n))))
 const passes:[number,boolean][]=[[.44,push>0],[-.20,false]]
 for(let step=0;step<stepCount;step++){
   for(let pi=0;pi<2;pi++){
     const factor=passes[pi][0], doPush=passes[pi][1]
     delta.fill(0); sumW.fill(0)
     for(let k=0;k<interiorEdges.length;k+=2){
       const a=interiorEdges[k], b=interiorEdges[k+1]
       const v=a*3, w=b*3
       const dx=p[w]-p[v], dy=p[w+1]-p[v+1], dz=p[w+2]-p[v+2]
       const d=Math.sqrt(dx*dx+dy*dy+dz*dz)
       const weight=1/(d>1e-5?d:1e-5)
       delta[v]+=weight*dx; delta[v+1]+=weight*dy; delta[v+2]+=weight*dz
       delta[w]-=weight*dx; delta[w+1]-=weight*dy; delta[w+2]-=weight*dz
       sumW[a]+=weight; sumW[b]+=weight
     }
     if(doPush&&bCount)heads.fill(-1)
     for(let bi=0;bi<bCount;bi++){
       const v=bVerts[bi], b=v*3, nv=next[v]*3, pv=prev[v]*3
       const px=p[pv]-p[b], py=p[pv+1]-p[b+1], pz=p[pv+2]-p[b+2]
       const nx=p[nv]-p[b], ny=p[nv+1]-p[b+1], nz=p[nv+2]-p[b+2]
       const dp=Math.sqrt(px*px+py*py+pz*pz), dn=Math.sqrt(nx*nx+ny*ny+nz*nz)
       const wp=1/(dp>1e-5?dp:1e-5), wn=1/(dn>1e-5?dn:1e-5)
       const invSum=1/(wp+wn)
       const mx=.5*(px+nx), my=.5*(py+ny), mz=.5*(pz+nz)
       const ix=(wp*px+wn*nx)*invSum, iy=(wp*py+wn*ny)*invSum, iz=(wp*pz+wn*nz)*invSum
       let bx=.55*mx+.45*ix, by=.55*my+.45*iy, bz=.55*mz+.45*iz
       if(pi===0&&sumW[v]>0){
         const invSW=1/sumW[v]
         bx=.92*bx+.08*delta[b]*invSW
         by=.92*by+.08*delta[b+1]*invSW
         bz=.92*bz+.08*delta[b+2]*invSW
       }
       delta[b]=bx; delta[b+1]=by; delta[b+2]=bz
       sumW[v]=1
       if(!doPush)continue
       const cxCell=Math.floor(p[b]*invCell)|0, cyCell=Math.floor(p[b+1]*invCell)|0, czCell=Math.floor(p[b+2]*invCell)|0
       let slot=(Math.imul(cxCell,73856093)^Math.imul(cyCell,19349663)^Math.imul(czCell,83492791))&sMask
       while(heads[slot]!==-1&&(cellX[slot]!==cxCell||cellY[slot]!==cyCell||cellZ[slot]!==czCell))slot=(slot+1)&sMask
       if(heads[slot]===-1){cellX[slot]=cxCell;cellY[slot]=cyCell;cellZ[slot]=czCell}
       chain[v]=heads[slot]; heads[slot]=v
     }
     if(doPush&&bCount)for(let bi=0;bi<bCount;bi++){
       const v=bVerts[bi], b=v*3, x=p[b], y=p[b+1], z=p[b+2]
       const pv=prev[v], nv=next[v], ppv=prev[pv], nnv=next[nv]
       const ix=Math.floor(x*invCell)|0, iy=Math.floor(y*invCell)|0, iz=Math.floor(z*invCell)|0
       for(let di=-1;di<=1;di++)for(let dj=-1;dj<=1;dj++)for(let dk=-1;dk<=1;dk++){
         const qx=(ix+di)|0, qy=(iy+dj)|0, qz=(iz+dk)|0
         let slot=(Math.imul(qx,73856093)^Math.imul(qy,19349663)^Math.imul(qz,83492791))&sMask
         while(heads[slot]!==-1&&(cellX[slot]!==qx||cellY[slot]!==qy||cellZ[slot]!==qz))slot=(slot+1)&sMask
         let w=heads[slot]
         for(let l=0;w>=0&&l<24;l++,w=chain[w]){
           if(w===v||w===pv||w===nv||w===nnv||w===ppv)continue
           const w3=3*w, dx=x-p[w3], dy=y-p[w3+1], dz=z-p[w3+2], r2=dx*dx+dy*dy+dz*dz
           if(r2>=cell2||r2<1e-14)continue
           const mag=.045*push*(cell/Math.sqrt(r2)-1)
           delta[b]+=mag*dx; delta[b+1]+=mag*dy; delta[b+2]+=mag*dz
         }
       }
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
       const sw=sumW[i]
       if(!(sw>0))continue
       const b=3*i, stepScale=factor/sw
       let sx=delta[b]*stepScale, sy=delta[b+1]*stepScale, sz=delta[b+2]*stepScale
       const sLen=Math.sqrt(sx*sx+sy*sy+sz*sz)+1e-12
       const sLim=stepLimits[i]
       if(sLen>sLim){const sSc=sLim/sLen; sx*=sSc; sy*=sSc; sz*=sSc}
       const dx=p[b]-initial[b]+sx, dy=p[b+1]-initial[b+1]+sy, dz=p[b+2]-initial[b+2]+sz
       const len=Math.sqrt(dx*dx+dy*dy+dz*dz)+1e-12
       const limit=limits[i]
       const scale=len>limit?limit/len:1
       p[b]=initial[b]+dx*scale; p[b+1]=initial[b+1]+dy*scale; p[b+2]=initial[b+2]+dz*scale
     }
     let stillBad=false
     for(let cascade=0;cascade<4;cascade++){
       let passReverted=false
       for(let a=0;a<f.length;a+=3){
         const i0=f[a]*3, i1=f[a+1]*3, i2=f[a+2]*3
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
             if(dot<=0||dot*dot<0.01*c2*p2)bad=true
           }
         }
         if(bad){
           p[i0]=prevP[i0]; p[i0+1]=prevP[i0+1]; p[i0+2]=prevP[i0+2]
           p[i1]=prevP[i1]; p[i1+1]=prevP[i1+1]; p[i1+2]=prevP[i1+2]
           p[i2]=prevP[i2]; p[i2+1]=prevP[i2+1]; p[i2+2]=prevP[i2+2]
           passReverted=true
         }
       }
       for(let k=0;k<adjEdges.length;k+=4){
         const u3=adjEdges[k]*3, v3=adjEdges[k+1]*3, a3=adjEdges[k+2]*3, b3=adjEdges[k+3]*3
         const ex=p[v3]-p[u3], ey=p[v3+1]-p[u3+1], ez=p[v3+2]-p[u3+2]
         const d1x=p[a3]-p[u3], d1y=p[a3+1]-p[u3+1], d1z=p[a3+2]-p[u3+2]
         const d2x=p[b3]-p[u3], d2y=p[b3+1]-p[u3+1], d2z=p[b3+2]-p[u3+2]
         const n1x=ey*d1z-ez*d1y, n1y=ez*d1x-ex*d1z, n1z=ex*d1y-ey*d1x
         const n2x=d2y*ez-d2z*ey, n2y=d2z*ex-d2x*ez, n2z=d2x*ey-d2y*ex
         const dot12=n1x*n2x+n1y*n2y+n1z*n2z
         if(dot12<0){
           const l1Sq=n1x*n1x+n1y*n1y+n1z*n1z
           const l2Sq=n2x*n2x+n2y*n2y+n2z*n2z
           if(l1Sq>1e-28&&l2Sq>1e-28&&dot12*dot12>0.8464*l1Sq*l2Sq){
             p[u3]=prevP[u3]; p[u3+1]=prevP[u3+1]; p[u3+2]=prevP[u3+2]
             p[v3]=prevP[v3]; p[v3+1]=prevP[v3+1]; p[v3+2]=prevP[v3+2]
             p[a3]=prevP[a3]; p[a3+1]=prevP[a3+1]; p[a3+2]=prevP[a3+2]
             p[b3]=prevP[b3]; p[b3+1]=prevP[b3+1]; p[b3+2]=prevP[b3+2]
             passReverted=true
           }
         }
       }
       if(!passReverted)break
       if(cascade===3)stillBad=true
     }
     if(stillBad){
       p.set(prevP)
       return performance.now()-t0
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
