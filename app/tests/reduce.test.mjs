import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { reduceBands, expandBands, exportBandsearchRecord } from '../src/math/reduce.ts'
import { parse, surface } from '../src/math/braid.ts'
import { invariants, verifyReductionInvariants } from '../src/math/invariants.ts'

const { knots } = JSON.parse(readFileSync(new URL('../src/catalog.json', import.meta.url), 'utf8'))
const inv = word => word.slice().reverse().map(x => -x)
const power = (generator, k) => Array(Math.abs(k)).fill(Math.sign(k) * generator)

// Verify the certificate using Artin's faithful action on a free group.
// This check does not use the BKL rewrite table or canonicalization.
function multiply(...words) {
  const out = []
  for (const word of words) for (const letter of word) {
    if (out.at(-1) === -letter) out.pop()
    else out.push(letter)
  }
  return out
}
function action(word, n) {
  const f = Array.from({ length: n }, (_, i) => [i+1])
  for (const g of word) {
    const i = Math.abs(g) - 1
    const a = f[i], b = f[i + 1]
    if (g > 0) {
      f[i] = multiply(a, b, inv(a))
      f[i+1] = a
    } else {
      f[i] = b
      f[i+1] = multiply(inv(b), a, b)
    }
  }
  return f
}
function sameBraid(a, b, n) {
  assert.deepEqual(action(a, n), action(b, n))
}

// A left-edge flype corresponds to the right-edge one by conjugation
// with the Garside half twist. See Lipshitz, Ng & Sarkar, equation (2.1).
function verifyFlype(word, move, n) {
  const rot = word.slice(move.at).concat(word.slice(0, move.at))
  assert.ok(rot.every(b => b.j === b.i+1))
  const w = expandBands(rot)
  const edge = Math.abs(w[0])
  assert.ok(edge === 1 || edge === n-1)
  const last = w.findLastIndex(g => Math.abs(g) === edge)
  const count = w.filter(g => Math.abs(g) === edge).length - 1
  assert.ok(count > 0 && count <= last)
  assert.ok(w.slice(0, count).every(g => g === w[0]))
  const k = count * Math.sign(w[0]), e = Math.sign(w[last])
  const X = w.slice(count, last), Y = w.slice(last+1)
  assert.ok([...X, ...Y].every(g => Math.abs(g) !== edge))
  assert.deepEqual(expandBands(move.replacement), [edge*e, ...X, ...power(edge, k), ...Y])
  const s = n-1, t = n
  const p = power(s, k-e), q = power(t, k-e)
  // Insert a stabilization between the first s^e and s^(k-e).
  sameBraid([e*s, e*t, ...p], [...q, e*s, e*t], n+1)
  sameBraid([e*t, e*s, ...q], [...p, e*t, e*s], n+1)
  // The remaining steps move powers of t through X,Y, rotate and destabilize.
  const toRight = g => edge === 1 ? Math.sign(g)*(n-Math.abs(g)) : g
  assert.ok([...X,...Y].map(toRight).every(g => Math.abs(g) <= n-2))
  return move.replacement.slice()
}

function replay(gens, n, result) {
  let current = gens.map(g => ({ i: Math.abs(g), j: Math.abs(g)+1, sign: Math.sign(g) }))
  for (const move of result.steps) {
    const { at, replacement } = move
    assert.ok(Number.isInteger(at) && at >= 0 && at < current.length)
    if (move.flype) {
      current = verifyFlype(current, move, n)
    } else {
      assert.ok(replacement.length === 0 || replacement.length === 2)
      const wrap = at === current.length-1
      if (wrap) current.unshift(current.pop())
      const pair = current.splice(wrap ? 0 : at, 2, ...replacement)
      assert.equal(pair.length, 2)
      sameBraid(expandBands(pair), expandBands(replacement), n)
    }
  }
  assert.deepEqual(result.bands, current)
}

function check(gens, n, goal) {
  const r = reduceBands(gens, n, goal)
  replay(gens, n, r)
  const expanded = expandBands(r.bands)
  const before = invariants(gens, n)
  const after = invariants(expanded, n)
  assert.equal(after.reason, undefined)
  assert.deepEqual(after, before)
  const surf = surface(n, r.bands.map(({i,j,sign}) => ({i,j,twist:sign})))
  const original = surface(n, gens.map(g => ({i:Math.abs(g), j:Math.abs(g)+1, twist:Math.sign(g)})))
  assert.ok(surf.genus <= original.genus)
  assert.equal(surf.count, original.count)
  assert.ok(r.explored <= 8192)
  assert.ok(r.bands.length <= gens.length)
  return { r, surf }
}

test('1-based BKL lifts and inverses, including skipped discs', () => {
  const a = { i: 2, j: 6, sign: 1 }
  const b = { ...a, sign: -1 }
  assert.deepEqual(expandBands([a]), [5,4,3,2,-3,-4,-5])
  assert.deepEqual(expandBands([b]), inv(expandBands([a])))
  sameBraid(expandBands([a,b]), [], 6)
})

test('all 249 catalogue certificates, genus values, Alexander and Jones', () => {
  let improved = 0, flypes = 0, steps = 0
  assert.equal(knots.length, 249)
  for (const { id, word, genus } of knots) {
    const { n, generators } = parse(word)
    const { span } = invariants(generators, n)
    assert.notEqual(span, null, id)
    const { r, surf } = check(generators, n, span / 2)
    assert.equal(span, 2 * surf.genus, id)
    assert.equal(surf.count, 1, id)
    assert.equal(surf.genus, genus, id)
    assert.equal(r.limited, false, id)
    assert.equal(r.bands.length, 2*genus+n-1, id)
    if (r.bands.length < word.length) improved++
    if (r.steps.some(s => s.flype)) flypes++
    steps += r.steps.length
    if (id === '9_35') {
      assert.deepEqual(invariants(generators, n).coefficients, ['7','-13','7'])
      assert.equal(r.bands.length, 6)
      assert.ok(r.bands.every(b => b.sign === 1))
      assert.ok(r.steps.some(s => s.flype))
    }
  }
  assert.equal(improved, 175)
  assert.ok(flypes && steps)
})

test('cyclic cancellations, splits, mirrors and deterministic choices', () => {
  for (const word of ['', 'Aa', 'AAa', 'Abba', '4:Aa', '3:ABba', '5:ABccba', 'AAABaB', 'AbAbAb', 'ABCBabc', 'AABaBBCbbDcBDC']) {
    const { n, generators: gs } = parse(word)
    for (const g of [gs, inv(gs), gs.map(x=>-x), gs.map(x=>Math.sign(x)*(n-Math.abs(x)))]) {
      const { r } = check(g,n,0)
      assert.deepEqual(reduceBands(g,n), r)
    }
  }
  assert.equal(check([1,-1],2).surf.parts, 2)
  assert.equal(check([1,1,1,2,-1,2],3).surf.genus,1)
})

test('small random links, every returned step checked independently', () => {
  let seed = 118304
  function draw(k) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return Math.floor(seed / 4294967296 * k)
  }
  for (let t = 0; t < 180; t++) {
    const n = 2+draw(5)
    const gs = Array.from({ length: draw(11) }, () => (1+draw(n-1))*(draw(2) ? 1 : -1))
    check(gs, n)
  }
})

test('hard budgets, invalid tokens and oversized objects', () => {
  const word = Array.from({length: 8192}, (_, i) => i%2 ? -2 : 1)
  const long = reduceBands(word,3)
  assert.equal(long.limited, true)
  assert.equal(long.explored, 0)
  assert.deepEqual(expandBands(long.bands), word)
  assert.equal(reduceBands(word.map(Math.sign),2).bands.length, 0)
  const wide = Array.from({length: 48}, (_, i) => i%2 ? -1 : 3)
  const result = reduceBands(wide, 4)
  assert.equal(result.limited, true)
  assert.ok(result.explored <= 8192)
  assert.deepEqual(expandBands(reduceBands([126],127).bands), [126])
  for (const a of [[0], [-0], [2], [-2], [Infinity], ['1'], [null], [1.5], [NaN], null, new Array(8192), Array(8193).fill(1)]) {
    assert.throws(() => reduceBands(a,2), RangeError)
  }
  for (const n of [0,-1,128,Infinity,NaN,1.1]) assert.throws(() => reduceBands([],n), RangeError)
  for (const g of [-1,Infinity,NaN,0.5]) assert.throws(() => reduceBands([],1,g), RangeError)
  for (const b of [null, [null], [{i:1,j:1,sign:1}], [{i:0,j:1,sign:1}], [{i:1,j:128,sign:1}],
                    [{i:1,j:3,sign:-2}], Array(8192).fill({i:1,j:127,sign:1})]) {
    assert.throws(() => expandBands(b), RangeError)
  }
})

// Independent unreduced Fox minor over Laurent polynomials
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

// Independent planar-diagram Kauffman bracket directly from braid closure
function pdBracket(word, n) {
  const N = word.length
  const end = new Uint16Array(N * 4)
  const firstIn = new Int32Array(n).fill(-1)
  const lastOut = new Int32Array(n).fill(-1)
  for (let k = 0; k < N; k++) {
    const g = word[k], i = Math.abs(g) - 1
    const uIn = 4 * k, uOut = 4 * k + 1, oIn = 4 * k + 2, oOut = 4 * k + 3
    const inA = g > 0 ? oIn : uIn, outA = g > 0 ? oOut : uOut
    const inB = g > 0 ? uIn : oIn, outB = g > 0 ? uOut : oOut
    if (lastOut[i] >= 0) { end[lastOut[i]] = inA; end[inA] = lastOut[i] }
    else firstIn[i] = inA
    if (lastOut[i + 1] >= 0) { end[lastOut[i + 1]] = inB; end[inB] = lastOut[i + 1] }
    else firstIn[i + 1] = inB
    lastOut[i] = outB
    lastOut[i + 1] = outA
  }
  let free = 0
  for (let s = 0; s < n; s++) {
    if (firstIn[s] >= 0) { end[lastOut[s]] = firstIn[s]; end[firstIn[s]] = lastOut[s] }
    else free++
  }
  const loopDelta = (poly) => {
    const res = new Map()
    for (const [d, c] of poly) for (const k of [d - 1, d + 1]) res.set(k, (res.get(k) ?? 0n) - c)
    return res
  }
  if (!N) {
    let res = new Map([[0, 1n]])
    while (free-- > 1) res = loopDelta(res)
    return '1'
  }
  const left = new Set(word.map((_, i) => i))
  let states = new Map([[String.fromCharCode(...end), new Map([[0, 1n]])]])
  while (left.size > 0) {
    let best = null, top = 0
    for (const id of left) {
      let score = 0
      for (let i = 4 * id; i < 4 * id + 4; i++) if (!left.has(end[i] >> 2) || (end[i] >> 2) === id) score++
      if (best === null || score > top) { top = score; best = id }
    }
    left.delete(best)
    const sign = Math.sign(word[best])
    const next = new Map()
    for (const [s, pol] of states) {
      for (const oriented of [true, false]) {
        const p = Uint16Array.from(s, (c) => c.charCodeAt(0))
        let closed = 0
        const join = (a, b) => {
          const u = p[a], v = p[b]
          if (u === b) closed++
          else { p[u] = v; p[v] = u }
          p[a] = p[b] = 0
        }
        const o = 4 * best
        join(o, oriented ? o + 3 : o + 2)
        join(o + 1, oriented ? o + 2 : o + 3)
        if (!left.size) closed--
        let temp = pol
        while (closed-- > 0) temp = loopDelta(temp)
        const key = String.fromCharCode(...p)
        const poly = next.get(key) ?? new Map()
        const shift = sign * (oriented ? 1 : 2)
        for (const [k, v] of temp) poly.set(k + shift, (poly.get(k + shift) ?? 0n) - v)
        next.set(key, poly)
      }
    }
    states = next
  }
  let res = [...states.values()][0]
  while (free-- > 0) res = loopDelta(res)
  const sup = (x) => [...String(x)].map((c) => (c === '-' ? '⁻' : '⁰¹²³⁴⁵⁶⁷⁸⁹'[+c])).join('')
  return [...res.entries()]
    .filter(([, v]) => v)
    .sort(([i], [j]) => j - i)
    .map(([d, c], i) =>
      (c < 0n ? (i ? ' − ' : '−') : i ? ' + ' : '') +
      (d && (c === 1n || c === -1n) ? '' : String(c < 0n ? -c : c)) +
      (d === 0 ? '' : 't' + (d === 2 ? '' : d % 2 === 0 ? sup(d / 2) : '^(' + d + '/2)')))
    .join('')
}

test('dual-path Alexander and Jones verification before and after reduction across all 249 knots', () => {
  for (const { id, word, genus } of knots) {
    const { n, generators } = parse(word)
    const r = reduceBands(generators, n, genus)
    const expanded = expandBands(r.bands)
    const checkRes = verifyReductionInvariants(generators, n, r.bands)
    assert.equal(checkRes.verified, true, id)

    // Independent unreduced Laurent Fox minor before & after reduction
    const alexBefore = directAlexander(generators, n)
    const alexAfter = directAlexander(expanded, n)
    assert.deepEqual(alexBefore, checkRes.before.coefficients, `${id}: directAlexander before`)
    assert.deepEqual(alexAfter, checkRes.after.coefficients, `${id}: directAlexander after`)
    assert.deepEqual(alexAfter, alexBefore, `${id}: directAlexander preserved`)

    // Independent planar-diagram Kauffman bracket before & after reduction
    const jonesBefore = pdBracket(generators, n)
    const jonesAfter = pdBracket(expanded, n)
    assert.equal(jonesBefore, checkRes.before.jones, `${id}: pdBracket before`)
    assert.equal(jonesAfter, checkRes.after.jones, `${id}: pdBracket after`)
    assert.equal(jonesAfter, jonesBefore, `${id}: pdBracket preserved`)
  }
})

test('exportBandsearchRecord JSON schema, 9_35 topology, and steps replay equivalence', () => {
  const k9 = knots.find(k => k.id === '9_35')
  assert.ok(k9)
  const b = parse(k9.word)
  const reduction = reduceBands(b.generators, b.n, k9.genus)
  const checkRes = verifyReductionInvariants(b.generators, b.n, reduction.bands)
  const rec = exportBandsearchRecord({
    knotId: k9.id,
    originalWord: b.word,
    strands: b.n,
    generators: b.generators,
    reduction,
    invariantsVerified: checkRes.verified,
    alexander: checkRes.before.alexander,
    jones: checkRes.before.jones,
  })
  const parsed = JSON.parse(JSON.stringify(rec))
  assert.equal(parsed.version, 1)
  assert.equal(parsed.knotId, '9_35')
  assert.equal(parsed.originalWord, k9.word)
  assert.equal(parsed.strands, 5)
  assert.equal(parsed.initialBands.length, 14)
  assert.equal(parsed.bands.length, 6)
  assert.deepEqual(parsed.before, {
    disks: 5,
    bandCount: 14,
    chi: -9,
    parts: 1,
    components: 1,
    genus: 5,
  })
  assert.deepEqual(parsed.after, {
    disks: 5,
    bandCount: 6,
    chi: -1,
    parts: 1,
    components: 1,
    genus: 1,
  })
  assert.equal(parsed.invariantsVerified, true)
  assert.equal(parsed.alexander, '7t² − 13t + 7')
  assert.ok(typeof parsed.jones === 'string' && parsed.jones.length > 0)
  assert.ok(Number.isInteger(parsed.explored) && parsed.explored > 0)
  assert.equal(parsed.limited, false)
  assert.ok(Array.isArray(parsed.steps) && parsed.steps.length > 0)

  // Replay steps from exported record and confirm equivalence with record.bands
  replay(b.generators, b.n, {
    bands: parsed.bands,
    explored: parsed.explored,
    limited: parsed.limited,
    steps: parsed.steps,
  })
})
