/** Indices i and j are 1-based. One entry represents one attached band.
 * A digit suffix rotates that band. A caret power produces separate bands. */
export type Ribbon = { i: number; j: number; twist: number }
export const LIMIT = 4096
export const SOURCE_LIMIT = 65536
export type Surface = {
  n: number; bands: Ribbon[]; twists: number; chi: number; parts: number
  count: number; genus: number; orientation: number[]; cycles: number[][]
}
export type Braid = Surface & {
  word: string; generators: number[] | null; writhe: number | null
  permutation: number[]; linking: number[][]; homogeneous: boolean
}
export type BraidErrorKind = 'syntax' | 'semantic' | 'topology'
export class BraidError extends Error {
  offset: number
  kind?: BraidErrorKind
  bandIndex?: number
  constructor(reason: string, offset: number, kind?: BraidErrorKind, bandIndex?: number) {
    super(reason)
    this.offset = offset
    if (kind !== undefined) this.kind = kind
    if (bandIndex !== undefined) this.bandIndex = bandIndex
  }
}
export function letter(index:number) {
  return String.fromCharCode((index>0?64:96)+Math.abs(index))
}
export function code(bands:Ribbon[],n:number) {
  let highest=1, word=''
  for(const b of bands) {
    if(b.j!==b.i+1)throw Error('A long band has no single Artin letter')
    highest=Math.max(highest,b.j)
    word+=letter(Math.sign(b.twist)*b.i)+(Math.abs(b.twist)>1?String(Math.abs(b.twist)):'')
  }
  return (highest===n?'':n+':')+word
}
const isDigit = (c: number) => c >= 48 && c <= 57
function isSpace(c: number): boolean {
  if (c === 32 || (c >= 9 && c <= 13)) return true
  if (c < 128) return false
  return c === 160 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff
}
/** Cyclically ordered ports on each disk. Crossing a ribbon moves to the
 * partner port, then to its successor in the oriented rim order. */
export function surface(n:number,bands:Ribbon[]):Surface {
  const m = bands.length
  if(!Number.isInteger(n)||n<1||n>27||m>LIMIT) throw RangeError('Invalid surface size')
  const deg = new Uint32Array(n)
  let twists=0
  for(let k=0;k<m;k++) {
    const {i,j,twist}=bands[k]
    if(!Number.isInteger(i)||!Number.isInteger(j)||i<1||j<=i||j>n||!Number.isInteger(twist)||twist===0)
      throw RangeError('Invalid ribbon')
    twists+=Math.abs(twist)
    if(twists>LIMIT) throw RangeError('Too many twists')
    deg[i-1]++
    deg[j-1]++
  }
  const offsets = new Uint32Array(n + 1)
  for (let d = 0; d < n; d++) offsets[d + 1] = offsets[d] + deg[d]
  const cursor = new Uint32Array(offsets.subarray(0, n))
  const ports = new Uint32Array(m * 2)
  for (let k = 0; k < m; k++) {
    const { i, j } = bands[k]
    ports[cursor[i - 1]++] = k * 2
    ports[cursor[j - 1]++] = k * 2 + 1
  }
  const orient = new Int8Array(n)
  const stack = new Int32Array(n)
  const next = new Uint32Array(m * 2)
  let parts=0,isolated=0
  for(let d=0;d<n;d++) {
    if(orient[d])continue
    parts++
    orient[d]=1
    let sp=0
    stack[sp++]=d
    while(sp>0){
      const r=stack[--sp]
      const start=offsets[r], l=offsets[r+1]-start
      if(!l){isolated++;continue}
      const dir=orient[r]
      for(let s=0;s<l;s++){
        const p=ports[start+s], bandIdx=p>>1, b=bands[bandIdx]
        const other=((p&1)?b.i:b.j)-1
        const side=dir*((b.twist&1)?1:-1)
        if(!orient[other]){orient[other]=side;stack[sp++]=other}
        else if(orient[other]!==side) throw new BraidError('Band twists make this surface non-orientable.',bandIdx,'topology',bandIdx)
        next[p^1]=ports[start+(s+l+dir)%l]
      }
    }
  }
  const visited=new Uint8Array(m*2),cycles:number[][]=[]
  for(let p=0;p<m*2;p++) {
    if(visited[p])continue
    const loop:number[]=[]
    for(let a=p;!visited[a];a=next[a]){visited[a]=1;loop.push(a)}
    cycles.push(loop)
  }
  const count=cycles.length+isolated, chi=n-m
  const genus=(2*parts-count-chi)/2
  if(!Number.isInteger(genus)||genus<0)throw Error('Invalid oriented boundary')
  return {n,bands,twists,chi,parts,count,genus,orientation:Array.from(orient),cycles}
}
export function parse(raw:string):Braid {
  if(typeof raw!=='string'||raw.length>SOURCE_LIMIT)throw new BraidError('Input exceeds 65,536 characters.',0,'syntax')
  const len = raw.length
  let hp = 0
  while (hp < len && isSpace(raw.charCodeAt(hp))) hp++
  let fixed = 0, hasHeader = false, headerEnd = 0
  if (hp < len && isDigit(raw.charCodeAt(hp))) {
    const dStart = hp
    while (hp < len && isDigit(raw.charCodeAt(hp))) hp++
    const dEnd = hp
    while (hp < len && isSpace(raw.charCodeAt(hp))) hp++
    if (hp < len && raw.charCodeAt(hp) === 58) {
      hasHeader = true
      fixed = Number(raw.slice(dStart, dEnd))
      headerEnd = hp + 1
    }
  }
  if(hasHeader&&(!Number.isInteger(fixed)||fixed<1||fixed>27))
    throw new BraidError('Use a strand count from 1 to 27.',0,'semantic')
  let pos=headerEnd,n=fixed||1,total=0,artin=true,writhe=0,homogeneous=true
  const bands:Ribbon[]=[], bandOffsets:number[]=[], parity=new Uint8Array(27), signAt=new Int8Array(27)
  const fail=(reason:string,at=pos,kind:BraidErrorKind='syntax'):never=>{throw new BraidError(reason,at,kind)}
  const number=()=>{
    const start=pos
    while(pos<len&&isDigit(raw.charCodeAt(pos)))pos++
    if(start===pos||raw.charCodeAt(start)===48)fail('Expected a nonzero integer without leading zeros.',start,'syntax')
    let num=0
    for(let k=start;k<pos;k++){
      num=num*10+(raw.charCodeAt(k)-48)
      if(num>LIMIT)fail('Integer exceeds the limit of 4,096.',start,'semantic')
    }
    return num
  }
  const spaces=()=>{while(pos<len&&isSpace(raw.charCodeAt(pos)))pos++}
  spaces()
  const first=pos<len?raw.charCodeAt(pos):-1
  const numeric=first===43||first===45||isDigit(first)
  while(pos<len) {
    const start=pos
    let i=0,sign=1,mult=1,reps=1
    if(numeric) {
      const c=raw.charCodeAt(pos)
      if(c===45||c===43){sign=c===45?-1:1;pos++}
      i=number()
      if(i>26)fail('Generator index must be in 1–26.',start,'semantic')
      if(pos<len){
        const sep=raw.charCodeAt(pos)
        if(sep!==44&&!isSpace(sep))fail('Separate signed indices with spaces or commas.',pos,'syntax')
      }
    } else {
      const c=raw.charCodeAt(pos++)
      if(c>=65&&c<=90)i=c-64
      else if(c>=97&&c<=122){i=c-96;sign=-1}
      else fail('Expected A–Z or a–z. Use spaces between numeric generators.',start,'syntax')
      if(pos<len&&raw.charCodeAt(pos)===94){
        pos++
        if(pos<len){
          const sc=raw.charCodeAt(pos)
          if(sc===45||sc===43){sign*=sc===45?-1:1;pos++}
        }
        reps=number()
      }else if(pos<len&&isDigit(raw.charCodeAt(pos)))mult=number()
    }
    if(fixed&&i>=fixed)fail('Generator outside the specified strand count.',start,'semantic')
    if(i+1>n)n=i+1
    if((total+=mult*reps)>LIMIT)fail('At most 4,096 half-twists per model.',start,'semantic')
    const p=1+(mult&1)
    if(parity[i]&&parity[i]!==p)fail('Use all odd or all even twists on '+letter(i)+' bands.',start,'semantic')
    parity[i]=p
    if(signAt[i]&&signAt[i]!==sign)homogeneous=false
    signAt[i]=sign
    if(mult!==1)artin=false
    writhe+=sign*reps
    const twist=sign*mult
    for(let r=0;r<reps;r++){bands.push({i,j:i+1,twist});bandOffsets.push(start)}
    spaces()
    if(pos<len&&raw.charCodeAt(pos)===44){pos++;spaces();if(pos===len)fail('Missing generator after comma.',pos-1,'syntax')}
  }
  let info:Surface
  try {
    info=surface(n,bands)
  } catch (e) {
    if(e instanceof BraidError&&e.kind==='topology'){
      const idx=e.bandIndex??e.offset
      throw new BraidError(e.message,bandOffsets[idx]??0,'topology',idx)
    }
    throw e
  }
  const permutation:number[]=[],linking:number[][]=[]
  const generators=artin?bands.map(b=>b.i*b.twist):null
  if(generators){
    // Map starting lanes to ending lanes, then count oriented intersections
    // between distinct closure cycles. Their algebraic crossing sum is twice lk.
    const lanes=Array.from({length:n},(_,i)=>i)
    for(const {i} of bands)[lanes[i-1],lanes[i]]=[lanes[i],lanes[i-1]]
    lanes.forEach((lane,i)=>{permutation[lane]=i+1})
    const group=new Int16Array(n).fill(-1)
    for(let r=0;r<n;r++){
      if(group[r]!==-1)continue
      const id=linking.length
      for(let k=r;group[k]===-1;k=permutation[k]-1)group[k]=id
      linking.push(new Array(info.count).fill(0))
    }
    if(linking.length!==info.count)throw Error('Closure and boundary disagree')
    for(let i=0;i<n;i++)lanes[i]=group[i]
    for(const {i,twist} of bands){
      const a=lanes[i-1],b=lanes[i]
      if(a!==b){
        linking[a][b]+=twist/2;linking[b][a]+=twist/2
        lanes[i-1]=b;lanes[i]=a
      }
    }
  }
  return {...info,word:code(bands,n),generators,writhe:artin?writhe:null,permutation,linking,homogeneous:artin&&homogeneous}
}
