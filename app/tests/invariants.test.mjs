import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { invariants, verifyReductionInvariants } from '../src/math/invariants.ts'
import { reduceBands } from '../src/math/reduce.ts'

const { knots } = JSON.parse(readFileSync(new URL('../src/catalog.json', import.meta.url)))
const generators = s => [...s].map(c => (c.toUpperCase().charCodeAt(0) - 64) * (c === c.toUpperCase() ? 1 : -1))
const abs = c => c < 0n ? -c : c

// Independent of Burau and Bareiss. Number arcs by underpass, impose
// Fox colouring equations, expand the minor along rows using subset DP.
function fromDT(dt) {
  const pairs = dt.map((e, i) => e > 0 ? [2 * i + 1, e] : [-e, 2 * i + 1])
  const ends = pairs.map(p => p[1]).sort((a, b) => a - b)
  const arc = t => ends.filter(x => x < t).length % dt.length
  const rows = pairs.map(([over, under]) => {
    const row = Array(dt.length).fill(0n)
    row[arc(over)] += 2n
    row[arc(under)]--
    row[(arc(under) + 1) % dt.length]--
    return row.slice(1)
  }).slice(1)
  const dp = Array(1 << rows.length)
  dp[0] = 1n
  function det(mask, row) {
    if (dp[mask] !== undefined) return dp[mask]
    let sign = 1n, sum = 0n
    for (let i = 0; i < rows.length; i++) {
      if (!(mask & (1 << i))) continue
      const c = rows[row][i]
      if (c) sum += sign * c * det(mask ^ (1 << i), row + 1)
      sign = -sign
    }
    dp[mask] = sum
    return sum
  }
  return abs(det(dp.length - 1, 0))
}

// Read back the actual UI notation into a map keyed by twice the t exponent.
function parseJones(s) {
  const terms = new Map()
  for (const raw of s.replaceAll(' ', '').replaceAll('−', '+-').split('+').filter(Boolean)) {
    const [c, e] = raw.split('t')
    let exponent = 0
    if (e?.startsWith('^(')) exponent = Number(e.slice(2, -3))
    else if (e !== undefined) {
      const regular = [...e].map(ch => ch === '⁻' ? '-' : '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(ch)).join('')
      exponent = Number(regular || '1') * 2
    }
    assert(!terms.has(exponent))
    terms.set(exponent, BigInt(c === '-' ? '-1' : c || '1'))
  }
  return terms
}

// Small, deliberately exponential oracle. Enumerate every crossing resolution
// and count disjoint circles from scratch on all layers of the closed diagram.
function bruteBracket(word, n) {
  const terms = new Map()
  const writhe = word.reduce((sum, g) => sum + Math.sign(g), 0)
  for (let mask = 0; mask < (1 << word.length); mask++) {
    let circles = (word.length + 1) * n
    const root = Array.from({ length: circles }, (_, i) => i)
    const find = i => root[i] === i ? i : find(root[i])
    function join(a, b) {
      if (find(a) !== find(b)) {
        root[find(b)] = find(a)
        circles--
      }
    }
    let power = -3 * writhe
    for (let k = 0; k < word.length; k++) {
      const i = Math.abs(word[k]) - 1, useE = mask & (1 << k)
      power += Math.sign(word[k]) * (useE ? -1 : 1)
      for (let j = 0; j < n; j++) {
        const v = k * n + j
        if (useE && j === i) {
          join(v, v + 1)
          join(v + n, v + n + 1)
          j++
        } else join(v, v + n)
      }
    }
    for (let j = 0; j < n; j++) join(j, word.length * n + j)
    let binomial = (writhe + circles - 1) % 2 ? -1n : 1n
    for (let j = 0; j < circles; j++) {
      const exponent = -(power + 4 * j - 2 * (circles - 1)) / 2
      const value = (terms.get(exponent) ?? 0n) + binomial
      if (value) terms.set(exponent, value)
      else terms.delete(exponent)
      binomial = binomial * BigInt(circles - 1 - j) / BigInt(j + 1)
    }
  }
  return terms
}

test('normalization, mirrors, disconnected and idle strands', () => {
  for (const [s, n, a, d, j, bound] of [
    ['', 1, '1', '1', '1', 0],
    ['A', 2, '1', '1', '1', 0],
    ['AAA', 2, 't² − t + 1', '3', '−t⁴ + t³ + t', 2],
    ['aaa', 2, 't² − t + 1', '3', 't⁻¹ + t⁻³ − t⁻⁴', 2],
    ['AbAb', 3, 't² − 3t + 1', '5', 't² − t + 1 − t⁻¹ + t⁻²', 1],
    ['AA', 2, 't − 1', '2', '−t^(5/2) − t^(1/2)', 1],
    ['Aa', 2, '0', '0', '−t^(1/2) − t^(-1/2)', 0],
    ['B', 3, '0', '0', '−t^(1/2) − t^(-1/2)', 0],
    ['AbAbAb', 3, 't⁴ − 4t³ + 6t² − 4t + 1', '16', '−t³ + 3t² − 2t + 4 − 2t⁻¹ + 3t⁻² − t⁻³', 1],
  ]) {
    const v = invariants(generators(s), n)
    assert.deepEqual([v.alexander, v.determinant, v.jones, v.projectionLowerBound], [a, d, j, bound], s)
    assert.equal(v.span, a === '0' ? null : v.coefficients.length - 1)
    assert.equal(v.reason, undefined)
  }
  assert.deepEqual(invariants([1, 3, 1, 3], 4), invariants([1, 1, 3, 3], 4))
  assert.equal(invariants([1, 1, 1], 3).alexander, '0')
  assert.equal(invariants([1, 1, 1], 3).jonesDegree, 4.5)
})

test('all 249 catalog entries: independent DT minor, Jones at -1, symmetry, genus and mirror', () => {
  assert.equal(knots.length, 249)
  for (const { id, dt, word, genus } of knots) {
    const g = generators(word)
    const n = 1 + Math.max(...g.map(Math.abs))
    const v = invariants(g, n)
    const d = fromDT(dt)
    assert.equal(v.reason, undefined, id)
    assert.equal(BigInt(v.determinant), d, id)
    assert.deepEqual(v.coefficients.toReversed(), v.coefficients, id)
    assert.equal(abs(v.coefficients.reduce((x, c) => x + BigInt(c), 0n)), 1n, id)
    assert.equal(v.span, 2 * genus, id)
    assert(v.span <= g.length - n + 1, id)
    const j = parseJones(v.jones)
    let atMinusOne = 0n
    for (const [e, c] of j) {
      assert(!(e % 2), id)
      atMinusOne += e % 4 ? -c : c
    }
    assert.equal(abs(atMinusOne), d, id)
    const mirror = invariants(g.map(x => -x), n)
    assert.equal(mirror.alexander, v.alexander, id)
    assert.deepEqual(parseJones(mirror.jones), new Map([...j].map(([e, c]) => [-e, c])), id)
    assert.equal(mirror.projectionLowerBound, v.projectionLowerBound, id)
  }
})

test('300 deterministic random words vs direct bracket, closure conjugation, ± Markov moves', () => {
  let seed = 45172
  const random = n => Math.floor((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 * n)
  for (let trial = 0; trial < 300; trial++) {
    const n = random(6) + 2
    const word = Object.freeze(Array.from({ length: random(9) }, () => (random(n - 1) + 1) * (random(2) ? 1 : -1)))
    const v = invariants(word, n)
    assert.deepEqual(parseJones(v.jones), bruteBracket(word, n), JSON.stringify({ word, n }))
    assert.deepEqual(v, invariants([...word, n], n + 1))
    assert.deepEqual(v, invariants([-n, ...word], n + 1))
    assert.deepEqual(v, invariants([1, ...word, -1], n))
    assert.deepEqual(v, invariants([...word.slice(1), ...word.slice(0, 1)], n))
    assert.deepEqual(invariants([1, 2, 1, ...word], n + 1), invariants([2, 1, 2, ...word], n + 1))
  }
})

test('invalid inputs, zero vs unavailable, capacity guards and exact large integers', () => {
  for (const [g, n] of [[[], -1], [[], 0], [[], 65], [[], NaN], [[], 1.5], [null, 1],
    [[-1], 1], [[0], 2], [[2], 2], [[-2], 2], [[NaN], 2], [[Infinity], 2], [[0.5], 2],
    [Array(100), 2], [Array(2 ** 32 - 1), 2]]) {
    const r = invariants(g, n)
    assert(r.reason)
    assert.deepEqual([r.determinant, r.span, r.alexander, r.jones, r.projectionLowerBound], Array(5).fill(null))
  }
  const unlink = invariants([], 64)
  assert.equal(unlink.jonesDegree, 31.5)
  assert.equal(unlink.projectionLowerBound, 0)
  assert.equal(unlink.alexander, '0')
  assert.equal(parseJones(unlink.jones).get(1), -916312070471295267n)
  assert.deepEqual(invariants(Array.from({ length: 65536 }, (_, i) => i % 2 ? 1 : -1), 2), invariants([], 2))
  assert.deepEqual(invariants(Array.from({ length: 63 }, (_, i) => i + 1), 64), invariants([], 1))
  const weave = m => Array.from({ length: m }, (_, i) => i % 2 ? -2 : 1)
  let a = 2n, b = 1n
  for (let i = 0; i <= 4096; i++) {
    if ([100, 256, 400, 4096].includes(i)) {
      const r = invariants(weave(i), 3)
      assert.equal(r.determinant, String(a - 2n))
      assert.equal(r.jones === null, i > 256)
      assert.equal(r.alexander === null, i > 256)
    }
    const c = a + b
    a = b
    b = c
  }
  const over = invariants(weave(65536), 3)
  assert.equal(over.determinant, null)
  assert(over.reason)
  const wide = invariants(Array.from({ length: 26 }, (_, i) => 1 + i % 13), 14)
  assert.equal(wide.jones, null)
  // T(14,2) and T(2,14) have the same unoriented link determinant.
  assert.equal(wide.determinant, '14')
  assert.deepEqual(wide.coefficients, invariants(Array(14).fill(1), 2).coefficients)
  assert(wide.reason?.includes('Jones'))
})

test('full editor width and length still compute the determinant', () => {
  const edge = Array.from({ length: 4096 }, (_, i) => (i % 26 + 1) * (i % 2 ? -1 : 1))
  const high = invariants(edge, 27)
  assert.equal(high.determinant.length, 1018)
  assert.equal(high.determinant, invariants(edge.map(g => -g), 27).determinant)
  assert.equal(high.alexander, null)
  assert.equal(high.jones, null)
})

test('two strands: closed form agrees with swapped torus parameters through both signs', () => {
  for (let m = 2; m <= 10; m++) {
    for (const s of [1, -1]) {
      const g = Array(m).fill(s)
      const row = Array.from({ length: m - 1 }, (_, i) => (i + 1) * s)
      const swapped = invariants([...row, ...row], m)
      const v = invariants(g, 2)
      assert.equal(v.alexander, swapped.alexander)
      if (swapped.jones !== null) assert.equal(v.jones, swapped.jones)
      assert.deepEqual(parseJones(v.jones), bruteBracket(g, 2))
    }
  }
  for (const m of [255, 256, 257, 4095, 4096]) {
    const v = invariants(Array(m).fill(1), 2)
    const mirror = invariants(Array(m).fill(-1), 2)
    assert.equal(v.reason, undefined)
    assert.equal(v.span, m - 1)
    assert.equal(v.determinant, String(m))
    assert.equal(v.jonesDegree, (3 * m - 1) / 2)
    assert.equal(mirror.jonesDegree, (1 - m) / 2)
    assert.deepEqual(parseJones(mirror.jones), new Map([...parseJones(v.jones)].map(([e, c]) => [-e, c])))
  }
})

// Independent unreduced Fox matrix over Laurent-polynomial maps.
function directAlexander(word, n) {
  const matrix = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n - 1 }, (_, j) => i === j ? new Map([[0, 1n]]) : new Map()))
  function accumulate(poly, exponent, coefficient) {
    const v = (poly.get(exponent) ?? 0n) + coefficient
    if (v) poly.set(exponent, v)
    else poly.delete(exponent)
  }
  for (const g of word) {
    const p = Math.abs(g) - 1, q = p + 1
    const a = g > 0 ? p : q, b = g > 0 ? q : p
    const over = matrix[a], under = matrix[b]
    matrix[b] = over
    matrix[a] = over.map((x, j) => {
      const y = new Map(x)
      for (const [e, c] of x) accumulate(y, e + Math.sign(g), -c)
      for (const [e, c] of under[j]) accumulate(y, e + Math.sign(g), c)
      return y
    })
  }
  for (let i = 0; i < n - 1; i++) accumulate(matrix[i][i], 0, -1n)
  const dp = new Map([[0, new Map([[0, 1n]])]])
  function det(row, mask) {
    if (dp.has(mask)) return dp.get(mask)
    const total = new Map()
    let sign = 1n
    for (let column = 0; column < n - 1; column++) {
      if (!(mask & (1 << column))) continue
      const cell = matrix[row][column]
      if (cell.size) {
        const minor = det(row + 1, mask ^ (1 << column))
        for (const [i, a] of cell) for (const [j, b] of minor) accumulate(total, i + j, sign * a * b)
      }
      sign = -sign
    }
    dp.set(mask, total)
    return total
  }
  const poly = det(0, (1 << (n - 1)) - 1)
  if (!poly.size) return ['0']
  const lo = Math.min(...poly.keys()), hi = Math.max(...poly.keys())
  const sign = poly.get(hi) < 0n ? -1n : 1n
  return Array.from({ length: hi - lo + 1 }, (_, i) => String(sign * (poly.get(i + lo) ?? 0n)))
}

test('full Alexander coefficients agree with the unreduced Laurent-polynomial minor', () => {
  for (const { word, id } of knots) {
    const g = generators(word)
    const n = 1 + Math.max(...g.map(Math.abs))
    assert.deepEqual(invariants(g, n).coefficients, directAlexander(g, n), id)
  }
  for (let r = 0; r < 4 ** 5; r++) {
    const g = Array.from({ length: 5 }, (_, i) => [1, -1, 2, -2][(r >> (2 * i)) & 3])
    assert.deepEqual(invariants(g, 3).coefficients, directAlexander(g, 3), g.join())
  }
})

test('Cheng (2026, arXiv:2610.16539) positive-link invariants, computeMs, and verifyReductionInvariants', () => {
  for (const [word, n, expectedSpan] of [
    ['AA', 2, 1],
    ['AAAA', 2, 3],
    ['ABAB', 3, 2],
  ]) {
    const g = generators(word)
    const v = invariants(g, n)
    assert.equal(v.reason, undefined, word)
    assert.equal(typeof v.computeMs, 'number', `${word}: computeMs is number`)
    assert.ok(Number.isFinite(v.computeMs) && v.computeMs >= 0, `${word}: computeMs non-negative`)
    assert.equal(v.span, expectedSpan, `${word}: span`)
    assert.deepEqual(v.coefficients, directAlexander(g, n), `${word}: Alexander matches Fox minor`)
    assert.deepEqual(parseJones(v.jones), bruteBracket(g, n), `${word}: Jones matches brute bracket`)
    assert.ok(v.projectionLowerBound !== null && v.projectionLowerBound >= 0, `${word}: projectionLowerBound present`)
  }

  // Positive 2-component link T(2,4) = AAAA has k = 2, Alexander t^3 - t^2 + t - 1 (det 4)
  const a4 = invariants(generators('AAAA'), 2)
  assert.equal(a4.determinant, '4')
  assert.equal(a4.alexander, 't³ − t² + t − 1')
  assert.deepEqual(a4.coefficients, ['-1', '1', '-1', '1'])

  // Dual-path reduction verification on 9_35, 5_2, and mismatch detection
  const ninetyFive = knots.find(k => k.id === '9_35')
  const g9 = generators(ninetyFive.word)
  const n9 = 1 + Math.max(...g9.map(Math.abs))
  const r9 = reduceBands(g9, n9, ninetyFive.genus)
  const check9 = verifyReductionInvariants(g9, n9, r9.bands)
  assert.equal(check9.verified, true)
  assert.equal(check9.before.alexander, check9.after.alexander)
  assert.equal(check9.before.jones, check9.after.jones)

  const mismatch = verifyReductionInvariants(generators('AAA'), 2, [{ i: 1, j: 2, sign: 1 }])
  assert.equal(mismatch.verified, false)
  assert.ok(mismatch.mismatchReason)
})
