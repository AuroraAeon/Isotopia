import { surface, type Ribbon } from './braid.ts'

/** BKL generators, written left-to-right. Index 1 labels the first disc. */
export type Band = { i: number; j: number; sign: 1 | -1 }
/** At the last index rotate the last band to the front before replacing the pair. */
export type ReductionStep =
  | { at: number; replacement: Band[]; flype?: false }
  // Rotate left by at, exchange the two outer powers, record the resulting word.
  | { at: number; replacement: Band[]; flype: true }
export type Reduction = { bands: Band[]; explored: number; limited: boolean; steps: ReductionStep[] }

const maxStrands = 127
const maxLength = 8192
const maxExpanded = 262144
const searchLength = 48
const maxStates = 8192

export function expandBands(bands: Band[]): number[] {
  if (!Array.isArray(bands) || bands.length > maxLength) throw new RangeError('Too many bands')
  let count = 0
  for (const b of bands) {
    if (!b || !Number.isInteger(b.i) || !Number.isInteger(b.j) || b.i < 1 || b.j > maxStrands ||
        b.i >= b.j || (b.sign !== 1 && b.sign !== -1)) throw new RangeError('Invalid band')
    count += (b.j - b.i) * 2 - 1
    if (count > maxExpanded) throw new RangeError('Expanded word is too long')
  }
  const word = new Array<number>(count)
  let next = 0
  for (const { i, j, sign } of bands) {
    for (let k = j - 1; k > i; k--) word[next++] = k
    word[next++] = sign * i
    for (let k = i + 1; k < j; k++) word[next++] = -k
  }
  return word
}

// One non-surrogate UTF-16 code unit per band. Two endpoints and an inverse bit.
const encode = (i: number, j: number) => (i << 8) | (j << 1)
const left = (v: number) => v >>> 8
const right = (v: number) => (v >>> 1) & 127
const unpack = (s: string): Band[] => Array.from(s, c => {
  const v = c.charCodeAt(0)
  return { i: left(v), j: right(v), sign: (v & 1) ? -1 : 1 }
})
const pair = String.fromCharCode
const pairKey = (x: number, y: number) => (x << 15) | y
const noRule: string[] = []
const cancel = ['']

/** Memoized pair moves. For i<j<k set x=a(j,k), y=a(i,j), z=a(i,k).
 * xy=yz=zx. From each uv=pq take all length-two cuts of uv q^-1 p^-1
 * and its inverse. This includes the mixed-sign slides with no sign guesses.
 */
function rules() {
  const table = new Map<number, string[]>()
  function add(a: number, b: number, c: number, d: number) {
    const key = pairKey(a, b)
    const replacement = pair(c, d)
    const group = table.get(key)
    if (!group) table.set(key, [replacement])
    else if (!group.includes(replacement)) group.push(replacement)
  }
  return (a: number, b: number): string[] => {
    if (a === b) return noRule
    if ((a ^ b) === 1) return cancel
    const key = pairKey(a, b)
    const hit = table.get(key)
    if (hit) return hit
    const s = left(a), t = right(a), u = left(b), v = right(b)
    if (s !== u && s !== v && t !== u && t !== v) {
      // Non-interleaving chords commute, including properly nested chords.
      const commute = (s < u && u < t) === (s < v && v < t)
      const out = commute ? [pair(b, a)] : noRule
      table.set(key, out)
      return out
    }
    const [i, j, k] = [...new Set([s, t, u, v])].sort((x, y) => x - y)
    const xyz = [encode(j, k), encode(i, j), encode(i, k)]
    for (let p = 0; p < 3; p++) {
      const x = xyz[p], y = xyz[(p + 1) % 3], z = xyz[(p + 2) % 3]
      for (const r of [[x, y, z ^ 1, y ^ 1], [y, z, y ^ 1, x ^ 1]]) {
        for (let q = 0; q < 4; q++) add(r[q], r[(q + 1) % 4], r[(q + 3) % 4] ^ 1, r[(q + 2) % 4] ^ 1)
      }
    }
    if (!table.has(key)) table.set(key, noRule)
    return table.get(key)!
  }
}

// Booth's least cyclic rotation. States themselves keep their actual order,
// so a returned certificate needs no implicit reindexing or conjugation.
function orbit(s: string) {
  const n = s.length
  if (n <= 1) return s
  let i = 0, j = 1, k = 0
  while (i < n && j < n && k < n) {
    const a = (i + k) % n
    const b = (j + k) % n
    const d = s.charCodeAt(a) - s.charCodeAt(b)
    if (d === 0) { k++; continue }
    if (d > 0) { i += k + 1; if (i === j) i++ }
    else { j += k + 1; if (i === j) j++ }
    k = 0
  }
  const start = i < j ? i : j
  return start === 0 ? s : s.slice(start) + s.slice(0, start)
}

// Twice the total genus. A cancellation may disconnect a surface for a link.
function twiceGenus(word: string, n: number) {
  const perm = Uint8Array.from({length: n + 1}, (_, i) => i)
  const parent = perm.slice()
  function root(i: number) {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]]
    return i
  }
  let components = n, boundary = 0
  for (let p = 0; p < word.length; p++) {
    const v = word.charCodeAt(p), a = left(v), b = right(v)
    const r = root(a), t = root(b)
    if (r !== t) { parent[t] = r; components-- }
    const w = perm[a]; perm[a] = perm[b]; perm[b] = w
  }
  for (let i = 1; i <= n; i++) {
    if (!perm[i]) continue
    boundary++
    let j = i
    while (perm[j]) { const k = perm[j]; perm[j] = 0; j = k }
  }
  return 2 * components + word.length - n - boundary
}

// Prefer immediate cancellations, then close inverse pairs and fewer sign
// changes. This only affects traversal order and has no mathematical force.
function priority(word: string) {
  const n = word.length
  let distance = 5, changes = 0
  for (let i = 0; i < n; i++) {
    const v = word.charCodeAt(i)
    const next = word.charCodeAt((i + 1) % n)
    if ((v ^ next) === 1) return n * 10
    changes += (v ^ next) & 1
    for (let d = 2; d < distance; d++) {
      if (word.charCodeAt((i + d) % n) === (v ^ 1)) { distance = d; break }
    }
  }
  return n * 10 + distance + Math.min(4, changes)
}

// A flype at an outside strand, only on the original adjacent Artin letters.
// After rotating, the word has the form a^k X a^e Y, e=±1, with X and Y
// disjoint from that outside strand. Its closure agrees with a^e X a^k Y.
function flypes(seed: string, n: number) {
  const result: { word: string; at: number }[] = []
  for (const edge of [1, n - 1]) {
    const sites: number[] = []
    for (let p = 0; p < seed.length; p++) if (left(seed.charCodeAt(p)) === edge) sites.push(p)
    if (sites.length < 2) continue
    for (let q = 0; q < sites.length; q++) {
      const at = sites[(q + 1) % sites.length]
      const w = seed.slice(at) + seed.slice(0, at)
      const last = (sites[q] + seed.length - at) % seed.length
      const block = sites.length - 1
      if (w.slice(0, block) !== w[0].repeat(block)) continue
      const word = w[last] + w.slice(block, last) + w.slice(0, block) + w.slice(last + 1)
      if (word !== w) result.push({ word, at })
    }
  }
  return result
}

type State = { word: string; prev: State | null; at: number; sub: string; flype?: true }

/** A bounded search for a surface with the same oriented closure. The optional
 * goal is only an early exit. Reaching it is never a proof of minimality. */
export function reduceBands(generators: number[], strands: number, targetGenus?: number): Reduction {
  if (!Number.isInteger(strands) || strands < 1 || strands > maxStrands) throw new RangeError('Invalid strand count')
  if (!Array.isArray(generators) || generators.length > maxLength) throw new RangeError('Braid is too long')
  if (targetGenus !== undefined && (!Number.isSafeInteger(targetGenus) || targetGenus < 0)) throw new RangeError('Invalid genus goal')
  const stack: number[] = []
  const steps: ReductionStep[] = []
  let writhe = 0
  for (const g of generators) {
    if (!Number.isInteger(g) || !g || Math.abs(g) >= strands) throw new RangeError('Invalid braid generator')
    const i = Math.abs(g)
    writhe += Math.sign(g)
    const b = encode(i, i + 1) | Number(g < 0)
    if (stack[stack.length - 1] === (b ^ 1)) {
      stack.pop()
      steps.push({ at: stack.length, replacement: [] })
    } else stack.push(b)
  }
  let shift = 0
  while (stack.length - shift > 1 && stack[shift] === (stack[stack.length - 1] ^ 1)) {
    steps.push({ at: stack.length - shift - 1, replacement: [] })
    stack.pop(); shift++
  }
  const seed = String.fromCharCode(...stack.slice(shift))
  const done = (s: string) => s.length === Math.abs(writhe) || twiceGenus(s, strands) <= 2 * (targetGenus ?? 0)
  if (done(seed)) return { bands: unpack(seed), explored: 0, limited: false, steps }
  if (seed.length > searchLength) return { bands: unpack(seed), explored: 0, limited: true, steps }

  const rewrite = rules()
  const seen = new Set([orbit(seed)])
  let best: State = { word: seed, prev: null, at: 0, sub: '' }
  const queue: State[][] = Array.from({length: (seed.length + 1) * 10}, () => [])
  let minBucket = queue.length
  const pushState = (st: State) => {
    const p = priority(st.word)
    queue[p].push(st)
    if (p < minBucket) minBucket = p
  }
  pushState(best)
  for (const { word, at } of flypes(seed, strands)) {
    const key = orbit(word)
    if (seen.has(key)) continue
    seen.add(key)
    pushState({ word, prev: best, at, sub: word, flype: true })
  }
  const cursor = new Uint32Array(queue.length)
  let explored = 0, limited = false
  // FIFO within each priority. The cap is on discovered states, including
  // the frontier, to bound memory even for words with many commuting letters.
  search: for (;;) {
    while (minBucket < queue.length && cursor[minBucket] >= queue[minBucket].length) minBucket++
    if (minBucket === queue.length) break
    const state = queue[minBucket][cursor[minBucket]++]
    const w = state.word, len = w.length
    explored++
    for (let at = 0; at < len; at++) {
      const wrap = at + 1 === len
      const choices = rewrite(w.charCodeAt(at), w.charCodeAt(wrap ? 0 : at + 1))
      for (const sub of choices) {
        const word = wrap ? sub + w.slice(1, -1) : w.slice(0, at) + sub + w.slice(at + 2)
        const key = orbit(word)
        if (seen.has(key)) continue
        seen.add(key)
        const child = { word, prev: state, at, sub }
        if (word.length < best.word.length) {
          best = child
          if (done(word)) break search
        }
        if (seen.size >= maxStates) { limited = true; break search }
        pushState(child)
      }
    }
  }
  const path: ReductionStep[] = []
  for (let p = best; p.prev; p = p.prev) {
    const move = { at: p.at, replacement: unpack(p.sub) }
    path.push(p.flype ? { ...move, flype: true } : move)
  }
  return { bands: unpack(best.word), explored, limited, steps: steps.concat(path.reverse()) }
}

export type SurfaceSummary = {
  disks: number
  bandCount: number
  chi: number
  parts: number
  components: number
  genus: number
}

export type BandsearchRecord = {
  version: 1
  knotId: string | null
  originalWord: string
  strands: number
  initialBands: Band[]
  bands: Band[]
  before: SurfaceSummary
  after: SurfaceSummary
  invariantsVerified: boolean
  alexander: string | null
  jones: string | null
  explored: number
  limited: boolean
  steps: ReductionStep[]
}

export type BandsearchRecordInput = {
  knotId?: string | null
  originalWord: string
  strands: number
  generators?: readonly number[] | null
  initialBands?: Band[]
  reduction: Reduction
  before?: SurfaceSummary
  after?: SurfaceSummary
  invariantsVerified?: boolean
  alexander?: string | null
  jones?: string | null
}

function summarizeSurface(n: number, bands: Band[]): SurfaceSummary {
  const ribbons: Ribbon[] = bands.map(b => ({ i: b.i, j: b.j, twist: b.sign }))
  const s = surface(n, ribbons)
  return {
    disks: s.n,
    bandCount: s.bands.length,
    chi: s.chi,
    parts: s.parts,
    components: s.count,
    genus: s.genus,
  }
}

export function exportBandsearchRecord(input: BandsearchRecordInput): BandsearchRecord {
  const initialBands: Band[] = input.initialBands
    ? input.initialBands.map(b => ({ i: b.i, j: b.j, sign: b.sign }))
    : input.generators
      ? Array.from(input.generators, g => ({
          i: Math.abs(g),
          j: Math.abs(g) + 1,
          sign: (g < 0 ? -1 : 1) as 1 | -1,
        }))
      : []
  const bands: Band[] = input.reduction.bands.map(b => ({ i: b.i, j: b.j, sign: b.sign }))
  const before = input.before
    ? { ...input.before }
    : summarizeSurface(input.strands, initialBands)
  const after = input.after
    ? { ...input.after }
    : summarizeSurface(input.strands, bands)
  const steps: ReductionStep[] = input.reduction.steps.map(step =>
    step.flype
      ? { at: step.at, replacement: step.replacement.map(b => ({ i: b.i, j: b.j, sign: b.sign })), flype: true }
      : { at: step.at, replacement: step.replacement.map(b => ({ i: b.i, j: b.j, sign: b.sign })) },
  )
  return {
    version: 1,
    knotId: input.knotId ?? null,
    originalWord: input.originalWord,
    strands: input.strands,
    initialBands,
    bands,
    before,
    after,
    invariantsVerified: input.invariantsVerified ?? false,
    alexander: input.alexander ?? null,
    jones: input.jones ?? null,
    explored: input.reduction.explored,
    limited: input.reduction.limited,
    steps,
  }
}
