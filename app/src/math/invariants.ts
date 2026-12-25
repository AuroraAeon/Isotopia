import { expandBands, type Band } from './reduce.ts'

/** Exact invariants of oriented closures of ordinary Artin braids. No DOM, no shared state. */
export type Invariants = {
  alexander: string | null
  determinant: string | null
  span: number | null
  /** Ascending powers of t, up to a unit. A zero polynomial has coefficients ["0"]. */
  coefficients: string[] | null
  jones: string | null
  jonesDegree: number | null
  /** Lower bound on the minimum band crossing count (Baader–Jörg–Villar, preprint). */
  projectionLowerBound: number | null
  reason?: string
  computeMs?: number
}

export type InvariantVerification = {
  verified: boolean
  before: Invariants
  after: Invariants
  mismatchReason?: string
}

const CHARS = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i))

function encodeEndpoints(buf: Uint8Array): string {
  let s = ''
  for (let k = 0; k < buf.length; k++) s += CHARS[buf[k]]
  return s
}

function withTiming(result: Invariants, start: number): Invariants {
  Object.defineProperty(result, 'computeMs', {
    value: performance.now() - start,
    enumerable: false,
    writable: true,
    configurable: true,
  })
  return result
}

const MAX_INPUT = 65_536
const MAX_STRANDS = 64
const MAX_LENGTH = 256
const MAX_PAIRINGS = 4096
const MAX_TRANSITIONS = 60_000
const STATE_BYTES = 8 * 1024 * 1024
const BYTE_STEPS = 256 * 1024 * 1024
const NAMES = '⁰¹²³⁴⁵⁶⁷⁸⁹'

function emptyResult(reason?: string): Invariants {
  return { alexander: null, determinant: null, span: null, coefficients: null,
    jones: null, jonesDegree: null, projectionLowerBound: null, ...(reason ? { reason } : {}) }
}

function superscript(i: number): string {
  return Array.from(String(i), ch => ch === '-' ? '⁻' : NAMES[Number(ch)]).join('')
}

function format(coefficients: bigint[], offset = 0): string {
  let result = ''
  for (let i = coefficients.length - 1; i >= 0; i--) {
    const c = coefficients[i]
    if (!c) continue
    const e = i + offset
    const magnitude = c < 0n ? -c : c
    result += result ? (c < 0n ? ' − ' : ' + ') : (c < 0n ? '−' : '')
    if (!e || magnitude !== 1n) result += String(magnitude)
    if (!e) continue
    result += 't'
    if (!Number.isInteger(e)) result += '^(' + (2 * e) + '/2)'
    else if (e !== 1) result += superscript(e)
  }
  return result || '0'
}

/** Kronecker substitution with centered digits, including negative coefficients.
 * B = 2^bits is chosen from a priori coefficient bounds, see docs/invariants.md.
 */
function decode(value: bigint, bits: bigint, limit: number): bigint[] {
  const mask = (1n << bits) - 1n
  const half = (mask + 1n) >> 1n
  const coefficients: bigint[] = []
  while (value) {
    if (coefficients.length > limit) throw new Error('Polynomial degree bound exceeded')
    const c = ((value + half) & mask) - half
    coefficients.push(c)
    value = (value - c) >> bits
  }
  return coefficients
}

function exact(a: bigint, b: bigint): bigint {
  if (b === 1n) return a
  const q = a / b
  if (q * b !== a) throw new Error('Nonintegral polynomial computation')
  return q
}

/** Fraction-free elimination with row pivoting, in place. */
function determinant(matrix: bigint[][]): bigint {
  const n = matrix.length
  if (!n) return 1n
  let previous = 1n, sign = 1n
  for (let k = 0; k < n - 1; k++) {
    if (!matrix[k][k]) {
      let r = k + 1
      while (r < n && !matrix[r][k]) r++
      if (r === n) return 0n
      const temp = matrix[k]
      matrix[k] = matrix[r]
      matrix[r] = temp
      sign = -sign
    }
    const pivot = matrix[k][k]
    for (let i = k + 1; i < n; i++) {
      for (let j = k + 1; j < n; j++) {
        matrix[i][j] = exact(matrix[i][j] * pivot - matrix[i][k] * matrix[k][j], previous)
      }
    }
    previous = pivot
  }
  return sign * matrix[n - 1][n - 1]
}

const identity = (n: number) => Array.from({ length: n }, (_, i) =>
  Array.from({ length: n }, (_, j): bigint => i === j ? 1n : 0n))

/** Reduced Burau (Morton), left multiplication, starting at the last letter.
 * Row i stores B^scales[i] times its actual value. Only one row changes per step.
 */
function alexander(word: number[], n: number, bits: bigint): bigint[] {
  if (n === 1) return [1n]
  const matrix = identity(n - 1)
  const scales = new Int32Array(n - 1)
  for (let k = word.length - 1; k >= 0; k--) {
    const direction = Math.sign(word[k])
    const i = Math.abs(word[k]) - 1
    const left = i - direction, right = i + direction
    const next = Math.max((scales[left] ?? 0) - direction, scales[i] - direction, scales[right] ?? 0)
    const a = bits * BigInt(next + direction - (scales[left] ?? 0))
    const b = bits * BigInt(next + direction - scales[i])
    const c = bits * BigInt(next - (scales[right] ?? 0))
    for (let j = 0; j < n - 1; j++) {
      matrix[i][j] = ((matrix[left]?.[j] ?? 0n) << a) - (matrix[i][j] << b)
        + ((matrix[right]?.[j] ?? 0n) << c)
    }
    scales[i] = next
  }
  for (let i = 0; i < n - 1; i++) matrix[i][i] -= 1n << (bits * BigInt(scales[i]))
  const geometric = ((1n << (bits * BigInt(n))) - 1n) / ((1n << bits) - 1n)
  const value = exact(determinant(matrix), geometric)
  if (!value) return [0n]
  // Remove any power of B before unpacking. Alexander is defined up to ±t^k.
  const zeroBits = BigInt((value & -value).toString(2).length - 1)
  const coefficients = decode(value >> (zeroBits / bits * bits), bits, word.length)
  return coefficients[coefficients.length - 1] < 0n ? coefficients.map(c => -c) : coefficients
}

/** Integer Fox colouring minor, useful beyond the full polynomial budget. */
function fox(word: number[], n: number): bigint {
  const matrix = identity(n)
  for (const g of word) {
    const i = Math.abs(g) - 1
    const over = g > 0 ? i : i + 1
    const under = g > 0 ? i + 1 : i
    const changed = matrix[under]
    for (let j = 0; j < n - 1; j++) changed[j] = 2n * matrix[over][j] - changed[j]
    matrix[under] = matrix[over]
    matrix[over] = changed
  }
  matrix.pop()
  for (let i = 0; i < n - 1; i++) matrix[i][i] -= 1n
  const d = determinant(matrix)
  return d < 0n ? -d : d
}

type Block = { n: number; word: number[] }

/** A generator absent from the word cuts the closure into a split union. */
function splitBlocks(word: number[], n: number): Block[] {
  const used = new Uint8Array(n)
  for (const g of word) used[Math.abs(g)] = 1
  const blocks: Block[] = []
  const membership = new Uint8Array(n)
  const offsets = new Uint8Array(n)
  let start = 0
  for (let i = 0; i < n; i++) {
    if (!used[i]) {
      blocks.push({ n: 0, word: [] })
      start = i
    }
    membership[i] = blocks.length - 1
    offsets[i] = start
    blocks[blocks.length - 1].n++
  }
  for (const g of word) {
    const i = Math.abs(g)
    blocks[membership[i]].word.push(g - Math.sign(g) * offsets[i])
  }
  return blocks
}

/** Each Temperley–Lieb diagram is the involution pairing its 2n endpoints.
 * Closing it adds edges i <-> i+n. Count each cycle of the union once.
 */
function loops(key: string, n: number, seen: Uint8Array): number {
  seen.fill(0)
  let count = 0
  for (let p = 0; p < n; p++) {
    if (seen[p]) continue
    count++
    let i = p
    while (!seen[i]) {
      seen[i] = 1
      const pair = key.charCodeAt(i)
      seen[pair] = 1
      i = pair < n ? pair + n : pair - n
    }
  }
  return count
}

/** With x=t^(1/2), the writhe-normalized generators are −x^s (I + x^s E).
 * Multiply by x^3 per negative crossing and x^(n-1) for the closure, so all
 * intermediate polynomials have nonnegative powers. Closed loops cost −x−1/x.
 */
function jones(blocks: Block[], n: number, m: number, k: number, widthBits: bigint): { values: bigint[]; offset: number } | null {
  // For a k-component link all powers of x are congruent to k-1 mod 2.
  // A half-width shift is enough per x. We unpack only after computing the trace.
  const bits = (widthBits + 1n) / 2n
  const peakBytes = Math.ceil((3 * m + 2 * n + 1) * Number(bits) / 8)
  let budget = Math.min(MAX_TRANSITIONS, Math.floor(BYTE_STEPS / peakBytes))
  const stateLimit = Math.min(MAX_PAIRINGS, Math.floor(STATE_BYTES / peakBytes))
  const delta = -((1n << (bits * 2n)) + 1n) // x times the closed-loop scalar
  let product = delta ** BigInt(blocks.length - 1)
  let offset = 1 - n
  for (const { n: width, word } of blocks) {
    if (width === 1) continue
    const len = width * 2
    const scratch = new Uint8Array(len)
    for (let p = 0; p < width; p++) {
      scratch[p] = p + width
      scratch[p + width] = p
    }
    let states = new Map([[encodeEndpoints(scratch), 1n]])
    for (const g of word) {
      budget -= states.size
      if (budget < 0) return null
      const next = new Map<string, bigint>()
      const add = (key: string, value: bigint) => {
        const sum = (next.get(key) ?? 0n) + value
        if (sum) next.set(key, sum)
        else next.delete(key)
      }
      const i = Math.abs(g) - 1, j = i + 1
      const stay = g > 0 ? bits : 2n * bits
      const join = g > 0 ? 2n * bits : bits
      if (g < 0) offset -= 3
      for (const [key, weight] of states) {
        const a = key.charCodeAt(i), b = key.charCodeAt(j)
        if (a === j) {
          // The two smoothings coalesce, with an extra circle in the E term.
          add(key, g > 0 ? weight << (bits * 3n) : weight)
        } else {
          add(key, -(weight << stay))
          for (let p = 0; p < len; p++) scratch[p] = key.charCodeAt(p)
          scratch[i] = j
          scratch[j] = i
          scratch[a] = b
          scratch[b] = a
          add(encodeEndpoints(scratch), -(weight << join))
        }
        if (next.size > stateLimit) return null
      }
      states = next
    }
    // All diagrams with the same number of circles have the same Markov trace.
    const totals = Array<bigint>(width + 1).fill(0n)
    for (const [key, weight] of states) totals[loops(key, width, scratch)] += weight
    let sum = 0n, factor = 1n
    for (let count = 1; count <= width; count++) {
      sum += (totals[count] * factor) << (bits * BigInt(width - count))
      factor *= delta
    }
    product *= sum
  }
  const parity = (k - 1 - offset) & 1
  if (parity) product = exact(product, 1n << bits)
  return { values: decode(product, 2n * bits, Math.floor((3 * m + 2 * (n - 1)) / 2)), offset: (offset + parity) / 2 }
}

function components(word: number[], n: number): number {
  const perm = Array.from({ length: n }, (_, i) => i)
  for (const g of word) {
    const i = Math.abs(g) - 1
    const first = perm[i]
    perm[i] = perm[i + 1]
    perm[i + 1] = first
  }
  let count = 0
  for (let i = 0; i < n; i++) {
    if (perm[i] < 0) continue
    count++
    let j = i
    while (perm[j] >= 0) {
      const k = perm[j]
      perm[j] = -1
      j = k
    }
  }
  return count
}

/** B₂ is infinite cyclic. The Burau matrix is [-t] and the two TL
 * eigenspaces have eigenvalues -x and x³. Expand geometric series directly.
 */
function twoStrands(power: number): { values: bigint[]; offset: number; alexander: bigint[] } {
  const m = Math.abs(power)
  if (!m) return { values: [-1n, -1n], offset: -0.5, alexander: [0n] }
  if (m === 1) return { values: [1n], offset: 0, alexander: [1n] }
  const alexander = Array.from({ length: m }, (_, i) => (m - 1 - i) % 2 ? -1n : 1n)
  const values = [...alexander, -1n]
  values[1] = 0n
  const offset = (m - 1) / 2
  return power < 0 ? { values: values.reverse(), offset: -offset - m, alexander }
    : { values, offset, alexander }
}

/** The caller supplies strand count explicitly, including idle strands.
 * Cancellation here is private. It must never change the displayed surface.
 */
export function invariants(generators: readonly number[], strands: number): Invariants {
  const startTime = performance.now()
  if (!Number.isSafeInteger(strands) || strands < 1 || strands > MAX_STRANDS) {
    return withTiming(emptyResult('Use 1–64 strands to compute invariants.'), startTime)
  }
  if (!Array.isArray(generators)) return withTiming(emptyResult('Expected an array of Artin generators.'), startTime)
  if (generators.length > MAX_INPUT) return withTiming(emptyResult('Invariants accept up to 65,536 generators.'), startTime)
  const stack: number[] = []
  for (let k = 0; k < generators.length; k++) {
    const g = generators[k]
    if (!Number.isSafeInteger(g) || g === 0 || Math.abs(g) >= strands) {
      return withTiming(emptyResult('Invalid generator at position ' + (k + 1) + '.'), startTime)
    }
    if (stack[stack.length - 1] === -g) stack.pop()
    else stack.push(g)
  }
  let start = 0
  while (stack.length > start + 1 && stack[start] === -stack[stack.length - 1]) {
    start++
    stack.pop()
  }
  let word = stack.slice(start)
  let n = strands
  // A single outer crossing can be moved to the end by cyclic conjugation,
  // removed by Markov destabilization, then the cut restored. Idle strands stay.
  const counts = new Uint32Array(n)
  for (const g of word) counts[Math.abs(g)]++
  let first = 1, last = n - 1
  while (first <= last && counts[first] === 1) first++
  while (first <= last && counts[last] === 1) last--
  if (first > 1 || last < n - 1) {
    word = word.filter(g => Math.abs(g) >= first && Math.abs(g) <= last)
      .map(g => g - Math.sign(g) * (first - 1))
    n = last - first + 2
  }
  const m = word.length
  const blocks = splitBlocks(word, n)
  const result = emptyResult()
  const skipped: string[] = []
  const bits = BigInt(2 * m + n + 2)
  const pair = n === 2 && m <= 4096 ? twoStrands(word.reduce((sum, g) => sum + g, 0)) : null
  let values: bigint[] | null = null
  if (pair) values = pair.alexander
  else if (blocks.length > 1) values = [0n]
  else if (m <= MAX_LENGTH && m * m * n ** 3 <= 5_000_000) values = alexander(word, n, bits)
  else skipped.push('Alexander')
  if (values) {
    result.coefficients = values.map(String)
    result.alexander = format(values)
    result.span = values.length === 1 && values[0] === 0n ? null : values.length - 1
    const d = values.reduce((v, c, k) => k % 2 ? v - c : v + c, 0n)
    result.determinant = String(d < 0n ? -d : d)
  } else if (m <= 4096 && m * n ** 3 <= 100_000_000) result.determinant = String(fox(word, n))
  else skipped.push('determinant')

  const k = components(word, n)
  const trace = pair ?? (m <= MAX_LENGTH ? jones(blocks, n, m, k, bits) : null)
  if (trace) {
    const { values: v, offset } = trace
    if (v.reduce((sum, c) => sum + c, 0n) !== (-2n) ** BigInt(k - 1)) throw new Error('Jones normalization')
    // The phase at t = −1 is immaterial, including links with half-integer powers.
    const signed = v.reduce((sum, c, i) => i % 2 ? sum - c : sum + c, 0n)
    const det = String(signed < 0n ? -signed : signed)
    if (det !== result.determinant) throw new Error('Invariant mismatch')
    const lo = v.findIndex(c => c !== 0n) + offset
    const hi = v.length - 1 + offset
    result.jones = format(v, offset)
    result.jonesDegree = hi
    result.projectionLowerBound = Math.max(0, Math.ceil((2 * Math.max(hi, -lo) - k + 1) / 4))
  } else skipped.push('Jones')
  if (skipped.length) result.reason = 'Exact computation limit reached for ' + skipped.join(', ') + '.'
  return withTiming(result, startTime)
}

export function verifyReductionInvariants(
  originalGens: readonly number[],
  originalStrands: number,
  reducedBands: Band[],
): InvariantVerification {
  const before = invariants(originalGens, originalStrands)
  let expanded: number[]
  try {
    expanded = expandBands(reducedBands)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { verified: false, before, after: emptyResult(msg), mismatchReason: msg }
  }
  const after = invariants(expanded, originalStrands)
  let compared = 0
  const mismatch = (reason: string): InvariantVerification => ({
    verified: false,
    before,
    after,
    mismatchReason: reason,
  })
  if (before.determinant !== null && after.determinant !== null) {
    compared++
    if (before.determinant !== after.determinant) {
      return mismatch(`Determinant mismatch: ${before.determinant} vs ${after.determinant}`)
    }
  }
  if (before.alexander !== null && after.alexander !== null) {
    compared++
    if (before.alexander !== after.alexander) {
      return mismatch(`Alexander polynomial mismatch: ${before.alexander} vs ${after.alexander}`)
    }
  }
  if (before.span !== null && after.span !== null) {
    compared++
    if (before.span !== after.span) {
      return mismatch(`Alexander span mismatch: ${before.span} vs ${after.span}`)
    }
  }
  if (before.coefficients !== null && after.coefficients !== null) {
    compared++
    if (
      before.coefficients.length !== after.coefficients.length ||
      before.coefficients.some((c, i) => c !== after.coefficients![i])
    ) {
      return mismatch('Alexander coefficients mismatch')
    }
  }
  if (before.jones !== null && after.jones !== null) {
    compared++
    if (before.jones !== after.jones) {
      return mismatch(`Jones polynomial mismatch: ${before.jones} vs ${after.jones}`)
    }
  }
  if (before.jonesDegree !== null && after.jonesDegree !== null) {
    compared++
    if (before.jonesDegree !== after.jonesDegree) {
      return mismatch(`Jones degree mismatch: ${before.jonesDegree} vs ${after.jonesDegree}`)
    }
  }
  if (before.projectionLowerBound !== null && after.projectionLowerBound !== null) {
    compared++
    if (before.projectionLowerBound !== after.projectionLowerBound) {
      return mismatch(`Projection lower bound mismatch: ${before.projectionLowerBound} vs ${after.projectionLowerBound}`)
    }
  }
  if (compared === 0) {
    return mismatch(before.reason ?? after.reason ?? 'No common computable invariants to verify.')
  }
  return { verified: true, before, after }
}
