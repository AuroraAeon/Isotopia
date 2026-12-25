import { build, defaults, layouts } from '../src/mesh/model.ts'
import { buffers } from '../src/mesh/buffers.ts'
import { parse, surface } from '../src/math/braid.ts'
import { reduceBands } from '../src/math/reduce.ts'
import { invariants } from '../src/math/invariants.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const { knots } = JSON.parse(readFileSync(new URL('../src/catalog.json', import.meta.url), 'utf8'))

// Only the oriented spatial polygons are visible to the diagram reader. Project
// along (1,p,q) onto (y - px, z - qx). Greater x is closer to the viewer. A
// positive braid crossing has sign -det(over tangent, under tangent) in these
// projected coordinates. Ignore projections with unresolved near-ties.

function project(model, [p, q]) {
  const curves = model.loops.map((loop) =>
    Array.from(loop, (i) => {
      const [x, y, z] = model.positions.subarray(3 * i, 3 * i + 3)
      return [y - p * x, z - q * x, x]
    }),
  )
  const seg = [],
    events = curves.map(() => []),
    crossings = []
  for (let l = 0; l < curves.length; l++) {
    const pts = curves[l]
    for (let j = 0; j < pts.length; j++) {
      const [x, y, z] = pts[j],
        [u, v, w] = pts[(j + 1) % pts.length]
      const a = u - x,
        b = v - y,
        c = w - z
      const minX = Math.min(x, u),
        maxX = Math.max(x, u),
        minY = Math.min(y, v),
        maxY = Math.max(y, v)
      for (const e of seg) {
        if (e.minX > maxX || e.maxX < minX || e.minY > maxY || e.maxY < minY) continue
        if (e.l === l && (j - e.j === 1 || j - e.j === pts.length - 1)) continue
        const dx = e.x - x,
          dy = e.y - y
        const det = a * e.b - b * e.a
        if (Math.abs(det) < 1e-14) {
          if (Math.abs(dx * b - dy * a) < 1e-12) return null
          continue
        }
        const t = (dx * e.b - dy * e.a) / det
        const f = (dx * b - dy * a) / det
        if (t < 0 || t > 1 || f < 0 || f > 1) continue
        if (Math.min(t, f, 1 - t, 1 - f) < 1e-8) return null
        const d = z + c * t - e.z - e.c * f
        if (Math.abs(d) < 1e-8) return null
        const sign = -Math.sign(det * d)
        const id = crossings.length
        events[l].push({ id, over: d > 0, t: j + t })
        events[e.l].push({ id, over: d < 0, t: e.j + f })
        crossings.push({ sign, l, m: e.l })
      }
      seg.push({ l, j, x, y, z, a, b, c, minX, maxX, minY, maxY })
    }
  }
  // Later components can add crossings to earlier ones.
  for (const a of events) {
    a.sort((x, y) => x.t - y.t)
    if (a.some((e, j) => j > 0 && e.t - a[j - 1].t < 1e-8)) return null
  }
  return { events, crossings }
}
// Cancel Reidemeister I kinks and II pairs to reduce the cost of the test.
// A type II pair must be consecutive on BOTH arcs, over-over on one,
// under-under on the other, with opposite crossing signs.
function simplify({ events, crossings }) {
  while (true) {
    const pairs = new Set(),
      del = new Set()
    search: for (const loop of events) {
      for (let t = 0; t < loop.length; t++) {
        const a = loop[t],
          b = loop[(t + 1) % loop.length]
        if (a.id === b.id) {
          del.add(a.id)
          break search
        }
        if (a.over !== b.over || crossings[a.id].sign === crossings[b.id].sign) continue
        const key = Math.min(a.id, b.id) * crossings.length + Math.max(a.id, b.id)
        if (pairs.has(key * 2 + Number(!a.over))) {
          del.add(a.id)
          del.add(b.id)
          break search
        }
        pairs.add(key * 2 + Number(a.over))
      }
    }
    if (!del.size) break
    events = events.map((loop) => loop.filter((e) => !del.has(e.id)))
  }
  const ids = [...new Set(events.flat().map((e) => e.id))]
  return {
    events: events.map((loop) => loop.map((e) => ({ ...e, id: ids.indexOf(e.id) }))),
    crossings: ids.map((i) => crossings[i]),
  }
}
const angles = Array.from({ length: 4 }, (_, i) => [
  Math.sin(i * 8 + 0.231) * 1.11,
  Math.cos(i * 4.864 + 0.123) * 0.625,
])

// A planar diagram state sum. Each crossing has four ports labelled
//   under-in, under-out, over-in, over-out.
// Splice the two smoothings into the planar matching, merging identical
// matchings. Powers here count x = sqrt(t). The oriented smoothing has
// weight -x^sign and its alternative has weight -x^(2 sign). Each extra
// closed circle contributes -x - x^-1. No braid word or model tags are read.
function bracket({ events, crossings }) {
  const N = crossings.length,
    end = new Uint16Array(N * 4)
  const port = (e) => 4 * e.id + 2 * Number(e.over)
  let free = events.filter((loop) => !loop.length).length
  for (const loop of events)
    for (let k = 0; k < loop.length; k++) {
      const a = port(loop[k]) + 1,
        b = port(loop[(k + 1) % loop.length])
      end[a] = b
      end[b] = a
    }
  // Eliminate crossings adjacent to the processed region first to limit the
  // number of simultaneous matchings. This is independent of strand count.
  const left = new Set(crossings.map((_, i) => i))
  let states = new Map([[String.fromCharCode(...end), new Map([[0, 1n]])]])
  function loopDelta(poly) {
    const result = new Map()
    for (const [degree, c] of poly)
      for (const k of [degree - 1, degree + 1]) result.set(k, (result.get(k) ?? 0n) - c)
    return result
  }
  while (left.size > 0) {
    let best = null,
      top = 0
    for (const id of left) {
      let score = 0
      for (let i = 4 * id; i < 4 * id + 4; i++)
        if (!left.has(end[i] >> 2) || end[i] >> 2 === id) score++
      if (best === null || score > top) {
        top = score
        best = id
      }
    }
    left.delete(best)
    const next = new Map()
    for (const [s, pol] of states) {
      for (const oriented of [true, false]) {
        const p = Uint16Array.from(s, (c) => c.charCodeAt(0))
        let closed = 0
        function join(a, b) {
          const u = p[a],
            v = p[b]
          if (u === b) closed++
          else {
            p[u] = v
            p[v] = u
          }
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
        const shift = crossings[best].sign * (oriented ? 1 : 2)
        for (const [k, v] of temp) poly.set(k + shift, (poly.get(k + shift) ?? 0n) - v)
        next.set(key, poly)
      }
    }
    states = next
    if (states.size > 6000) throw Error('too complex')
  }
  let res = [...states.values()][0]
  if (!N) free--
  while (free-- > 0) res = loopDelta(res)
  return [...res.entries()].filter(([k, v]) => v).sort(([i], [j]) => j - i)
}
function format(terms) {
  function sup(n) {
    return [...String(n)].map((c) => (c === '-' ? '⁻' : '⁰¹²³⁴⁵⁶⁷⁸⁹'[+c])).join('')
  }
  return terms
    .map(
      ([d, c], i) =>
        (c < 0n ? (i ? ' − ' : '−') : i ? ' + ' : '') +
        (d && (c === 1n || c === -1n) ? '' : String(c < 0n ? -c : c)) +
        (d === 0 ? '' : 't' + (d === 2 ? '' : d % 2 === 0 ? sup(d / 2) : '^(' + d + '/2)')),
    )
    .join('')
}
function bestProjection(model, min = 16) {
  let best
  for (const a of angles) {
    const raw = project(model, a)
    if (!raw) continue
    const d = simplify(raw)
    if (!best || d.crossings.length < best.crossings.length) best = d
    if (best.crossings.length <= min) break
  }
  assert.ok(best, 'no generic projection found')
  return best
}
function geometry(raw, opts, lower) {
  const s =
    lower !== undefined
      ? surface(
          raw.n,
          reduceBands(raw.generators, raw.n, lower).bands.map((b) => ({
            i: b.i,
            j: b.j,
            twist: b.sign,
          })),
        )
      : raw
  return build(s, opts)
}
function agree(word, opts, lower) {
  const raw = parse(word)
  const diagram = bestProjection(geometry(raw, opts, lower))
  const actual = format(bracket(diagram))
  const expected = invariants(raw.generators, raw.n).jones
  assert.equal(actual, expected, JSON.stringify({ word, opts, lower, actual, expected }))
  return diagram
}

test('signed Hopf links and chiral trefoils set the spatial handedness convention', () => {
  for (const sign of [1, -1]) {
    const letter = sign === 1 ? 'A' : 'a'
    const d = agree(letter.repeat(2), defaults)
    const lk = d.crossings.reduce((sum, c) => sum + (c.l === c.m ? 0 : c.sign), 0) / 2
    assert.equal(lk, sign)
    const trefoil = agree(letter.repeat(3), defaults)
    assert.equal(format(bracket(trefoil)), sign === 1 ? '−t⁴ + t³ + t' : 't⁻¹ + t⁻³ − t⁻⁴')
  }
  const mirror = build(parse('AAA'))
  for (let i = 0; i < mirror.positions.length; i += 3) mirror.positions[i] *= -1
  assert.equal(format(bracket(bestProjection(mirror))), 't⁻¹ + t⁻³ − t⁻⁴')
})

test('projected boundaries of 249 original and reduced words in all eight layouts', () => {
  assert.equal(knots.length, 249)
  assert.equal(layouts.length, 8)
  for (const k of knots) {
    for (const layout of layouts) {
      agree(k.word, { ...defaults, layout })
      agree(k.word, { ...defaults, layout }, k.genus)
    }
  }
})

test('multi-strand words, links, low resolution, extreme width, taper, repulsion and refinement', () => {
  const cases = [
    '',
    '4:',
    'Aa',
    'AbAbb',
    'AbAbAb',
    'AAABaB',
    'AAAbAb',
    'AAbAbb',
    'AABacBc',
    'AABaBBCbbDcBDC',
    'ABaCCbdCAbDc',
  ]
  for (const layout of layouts) {
    for (const word of cases) agree(word, { ...defaults, layout, resolution: 1 })
    for (const knobs of [
      { width: 1.55, height: 0.6, bow: 0.5, taper: -0.8, repulsion: 0 },
      { width: 0.35, height: 1.65, bow: 1.6, taper: 0.8, repulsion: 3 },
    ]) {
      for (const word of ['AAABaB', 'AABaBBCbbDcBDC']) {
        agree(word, { ...defaults, layout, resolution: 1, smooth: 8, refine: 1, ...knobs }, 1)
      }
    }
  }
})

test('a single multiply twisted band closes to an unknot, pretzel determinants match |pq + qr + rp|', () => {
  for (const word of ['A2', 'a3', 'A5', 'a8']) {
    const diagram = bestProjection(build(parse(word)))
    assert.equal(format(bracket(diagram)), '1')
  }
  for (const [word, p, q, r] of [
    ['A2A2A2', 2, 2, 2],
    ['AA3A5', 1, 3, 5],
    ['Aa3A5', 1, -3, 5],
    ['A3A3A3', 3, 3, 3],
  ]) {
    const diagram = bestProjection(build(parse(word)))
    const terms = bracket(diagram)
    // All these examples have odd component count, so only even powers of x.
    assert.ok(terms.every(([e]) => e % 2 === 0))
    const atMinusOne = terms.reduce((s, [e, c]) => s + (e % 4 === 0 ? c : -c), 0n)
    assert.equal(atMinusOne < 0n ? -atMinusOne : atMinusOne, BigInt(Math.abs(p * q + q * r + r * p)))
    if (word === 'A3A3A3')
      assert.equal(format(terms), invariants(parse('AABaBBCbbDcBDC').generators, 5).jones)
  }
})

// --- Independent 3D triangulated mesh manifold & self-intersection validator ---

function edgeKey(u, v, stride) {
  return u * stride + v
}

function validateManifold(model, label, { checkFolded = true } = {}) {
  const { positions: p, faces: f, loops } = model
  assert.equal(p.length % 3, 0, `${label}: positions length divisible by 3`)
  assert.equal(f.length % 3, 0, `${label}: faces length divisible by 3`)
  const V = p.length / 3
  const F = f.length / 3
  for (let i = 0; i < p.length; i++) {
    assert.ok(Number.isFinite(p[i]), `${label}: finite coordinate at ${i}`)
  }

  const stride = V + 1
  const directed = new Map() // u*stride + v -> face index
  const vertUsed = new Uint8Array(V)
  const parent = Int32Array.from({ length: V }, (_, i) => i)
  const find = (x) => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]]
    return x
  }
  const unite = (x, y) => {
    const rx = find(x), ry = find(y)
    if (rx !== ry) parent[ry] = rx
  }

  for (let fi = 0; fi < F; fi++) {
    const o = fi * 3
    const a = f[o], b = f[o + 1], c = f[o + 2]
    assert.ok(a < V && b < V && c < V, `${label}: vertex index in range at face ${fi}`)
    assert.ok(a !== b && b !== c && c !== a, `${label}: distinct face vertices at face ${fi}`)
    vertUsed[a] = 1
    vertUsed[b] = 1
    vertUsed[c] = 1
    unite(a, b)
    unite(b, c)

    const a3 = a * 3, b3 = b * 3, c3 = c * 3
    const abx = p[b3] - p[a3], aby = p[b3 + 1] - p[a3 + 1], abz = p[b3 + 2] - p[a3 + 2]
    const acx = p[c3] - p[a3], acy = p[c3 + 1] - p[a3 + 1], acz = p[c3 + 2] - p[a3 + 2]
    const nx = aby * acz - abz * acy
    const ny = abz * acx - abx * acz
    const nz = abx * acy - aby * acx
    const n2 = nx * nx + ny * ny + nz * nz
    assert.ok(n2 > 1e-30, `${label}: degenerate triangle at face ${fi} (area2=${n2})`)

    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = edgeKey(u, v, stride)
      assert.ok(!directed.has(k), `${label}: duplicate/non-orientable half-edge (${u}->${v})`)
      directed.set(k, fi)
    }
  }

  let usedCount = 0
  let components = 0
  for (let v = 0; v < V; v++) {
    if (vertUsed[v]) {
      usedCount++
      if (parent[v] === v) components++
    }
  }
  assert.equal(usedCount, V, `${label}: orphan vertices present`)
  assert.equal(components, model.parts, `${label}: connected components (${components}) !== model.parts (${model.parts})`)

  const boundaryNext = new Map()
  let interiorHalfEdges = 0
  for (const [k, fi] of directed) {
    const u = Math.floor(k / stride)
    const v = k - u * stride
    const twin = directed.get(edgeKey(v, u, stride))
    if (twin !== undefined) {
      interiorHalfEdges++
      if (checkFolded && u < v) {
        // Check folded-edge condition on adjacent faces fi and twin
        const f1o = fi * 3, f2o = twin * 3
        const c1 = f[f1o] !== u && f[f1o] !== v ? f[f1o] : f[f1o + 1] !== u && f[f1o + 1] !== v ? f[f1o + 1] : f[f1o + 2]
        const c2 = f[f2o] !== u && f[f2o] !== v ? f[f2o] : f[f2o + 1] !== u && f[f2o + 1] !== v ? f[f2o + 1] : f[f2o + 2]
        const u3 = u * 3, v3 = v * 3, c1_3 = c1 * 3, c2_3 = c2 * 3
        const ex = p[v3] - p[u3], ey = p[v3 + 1] - p[u3 + 1], ez = p[v3 + 2] - p[u3 + 2]
        const d1x = p[c1_3] - p[u3], d1y = p[c1_3 + 1] - p[u3 + 1], d1z = p[c1_3 + 2] - p[u3 + 2]
        const d2x = p[c2_3] - p[u3], d2y = p[c2_3 + 1] - p[u3 + 1], d2z = p[c2_3 + 2] - p[u3 + 2]
        // Face normals (with opposite edge orientations: u->v in fi, v->u in twin)
        const n1x = ey * d1z - ez * d1y, n1y = ez * d1x - ex * d1z, n1z = ex * d1y - ey * d1x
        const n2x = d2y * ez - d2z * ey, n2y = d2z * ex - d2x * ez, n2z = d2x * ey - d2y * ex
        const l1 = Math.hypot(n1x, n1y, n1z), l2 = Math.hypot(n2x, n2y, n2z)
        const dotN = (n1x * n2x + n1y * n2y + n1z * n2z) / (l1 * l2)
        if (dotN < -0.995) {
          // Verify c2 does not fold back onto the same side of edge (u,v) as c1
          const eLen2 = ex * ex + ey * ey + ez * ez
          const t1 = (d1x * ex + d1y * ey + d1z * ez) / eLen2
          const t2 = (d2x * ex + d2y * ey + d2z * ez) / eLen2
          const px1 = d1x - t1 * ex, py1 = d1y - t1 * ey, pz1 = d1z - t1 * ez
          const px2 = d2x - t2 * ex, py2 = d2y - t2 * ey, pz2 = d2z - t2 * ez
          assert.ok(px1 * px2 + py1 * py2 + pz1 * pz2 <= 0, `${label}: folded interior edge (${u},${v}) between faces ${fi} and ${twin}`)
        }
      }
    } else {
      assert.ok(!boundaryNext.has(u), `${label}: non-manifold boundary vertex ${u}`)
      boundaryNext.set(u, v)
    }
  }

  let loopEdgeCount = 0
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li]
    for (let k = 0; k < loop.length; k++) {
      const u = loop[k], v = loop[(k + 1) % loop.length]
      assert.equal(boundaryNext.get(u), v, `${label}: boundary loop ${li} edge (${u}->${v}) mismatch`)
      loopEdgeCount++
    }
  }
  assert.equal(loopEdgeCount, boundaryNext.size, `${label}: boundary edges (${boundaryNext.size}) !== loop edges (${loopEdgeCount})`)

  const E = interiorHalfEdges / 2 + boundaryNext.size
  assert.equal(V - E + F, model.chi, `${label}: Euler characteristic V(${V})-E(${E})+F(${F})=${V - E + F} !== chi(${model.chi})`)
}

// 2D helpers for coplanar triangle-triangle and point-in-triangle tests
function orient2D(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

function segsIntersect2D(ax, ay, bx, by, cx, cy, dx, dy) {
  const o1 = orient2D(ax, ay, bx, by, cx, cy)
  const o2 = orient2D(ax, ay, bx, by, dx, dy)
  const o3 = orient2D(cx, cy, dx, dy, ax, ay)
  const o4 = orient2D(cx, cy, dx, dy, bx, by)
  const eps = 1e-11
  if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
      ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) return true
  const onSeg = (px, py, qx, qy, rx, ry) =>
    Math.abs(orient2D(px, py, qx, qy, rx, ry)) <= eps &&
    rx >= Math.min(px, qx) - eps && rx <= Math.max(px, qx) + eps &&
    ry >= Math.min(py, qy) - eps && ry <= Math.max(py, qy) + eps
  return onSeg(ax, ay, bx, by, cx, cy) || onSeg(ax, ay, bx, by, dx, dy) ||
         onSeg(cx, cy, dx, dy, ax, ay) || onSeg(cx, cy, dx, dy, bx, by)
}

function pointInTri2D(px, py, ax, ay, bx, by, cx, cy) {
  const o1 = orient2D(ax, ay, bx, by, px, py)
  const o2 = orient2D(bx, by, cx, cy, px, py)
  const o3 = orient2D(cx, cy, ax, ay, px, py)
  const eps = 1e-11
  return (o1 >= -eps && o2 >= -eps && o3 >= -eps) || (o1 <= eps && o2 <= eps && o3 <= eps)
}

function coplanarTriTri2D(p0x, p0y, p1x, p1y, p2x, p2y, q0x, q0y, q1x, q1y, q2x, q2y) {
  const pEdges = [[p0x, p0y, p1x, p1y], [p1x, p1y, p2x, p2y], [p2x, p2y, p0x, p0y]]
  const qEdges = [[q0x, q0y, q1x, q1y], [q1x, q1y, q2x, q2y], [q2x, q2y, q0x, q0y]]
  for (const [ax, ay, bx, by] of pEdges) {
    for (const [cx, cy, dx, dy] of qEdges) {
      if (segsIntersect2D(ax, ay, bx, by, cx, cy, dx, dy)) return true
    }
  }
  return pointInTri2D(p0x, p0y, q0x, q0y, q1x, q1y, q2x, q2y) ||
         pointInTri2D(q0x, q0y, p0x, p0y, p1x, p1y, p2x, p2y)
}

// Segment (s0 -> s1) vs triangle (t0, t1, t2) where s0/s1 are NOT vertices of T
function segTriIntersect(s0x, s0y, s0z, s1x, s1y, s1z, t0x, t0y, t0z, t1x, t1y, t1z, t2x, t2y, t2z) {
  const dx = s1x - s0x, dy = s1y - s0y, dz = s1z - s0z
  const e1x = t1x - t0x, e1y = t1y - t0y, e1z = t1z - t0z
  const e2x = t2x - t0x, e2y = t2y - t0y, e2z = t2z - t0z
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
  const det = e1x * px + e1y * py + e1z * pz
  if (Math.abs(det) < 1e-12) return false
  const inv = 1 / det
  const tx = s0x - t0x, ty = s0y - t0y, tz = s0z - t0z
  const u = (tx * px + ty * py + tz * pz) * inv
  if (u < -1e-9 || u > 1 + 1e-9) return false
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x
  const v = (dx * qx + dy * qy + dz * qz) * inv
  if (v < -1e-9 || u + v > 1 + 1e-9) return false
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv
  return t >= -1e-9 && t <= 1 + 1e-9
}

// Moller (1997) 3D triangle-triangle intersection for disjoint-vertex triangles
function mollerTriTri(p, a0, a1, a2, b0, b1, b2) {
  const i0 = a0 * 3, i1 = a1 * 3, i2 = a2 * 3
  const j0 = b0 * 3, j1 = b1 * 3, j2 = b2 * 3
  const p0x = p[i0], p0y = p[i0 + 1], p0z = p[i0 + 2]
  const p1x = p[i1], p1y = p[i1 + 1], p1z = p[i1 + 2]
  const p2x = p[i2], p2y = p[i2 + 1], p2z = p[i2 + 2]
  const q0x = p[j0], q0y = p[j0 + 1], q0z = p[j0 + 2]
  const q1x = p[j1], q1y = p[j1 + 1], q1z = p[j1 + 2]
  const q2x = p[j2], q2y = p[j2 + 1], q2z = p[j2 + 2]

  // Plane of T2
  const f1x = q1x - q0x, f1y = q1y - q0y, f1z = q1z - q0z
  const f2x = q2x - q0x, f2y = q2y - q0y, f2z = q2z - q0z
  let n2x = f1y * f2z - f1z * f2y, n2y = f1z * f2x - f1x * f2z, n2z = f1x * f2y - f1y * f2x
  const n2Len = Math.hypot(n2x, n2y, n2z)
  if (n2Len === 0) return false
  n2x /= n2Len; n2y /= n2Len; n2z /= n2Len
  const d2 = -(n2x * q0x + n2y * q0y + n2z * q0z)

  const dp0 = n2x * p0x + n2y * p0y + n2z * p0z + d2
  const dp1 = n2x * p1x + n2y * p1y + n2z * p1z + d2
  const dp2 = n2x * p2x + n2y * p2y + n2z * p2z + d2
  const eps = 1e-11
  if ((dp0 > eps && dp1 > eps && dp2 > eps) || (dp0 < -eps && dp1 < -eps && dp2 < -eps)) return false

  // Plane of T1
  const e1x = p1x - p0x, e1y = p1y - p0y, e1z = p1z - p0z
  const e2x = p2x - p0x, e2y = p2y - p0y, e2z = p2z - p0z
  let n1x = e1y * e2z - e1z * e2y, n1y = e1z * e2x - e1x * e2z, n1z = e1x * e2y - e1y * e2x
  const n1Len = Math.hypot(n1x, n1y, n1z)
  if (n1Len === 0) return false
  n1x /= n1Len; n1y /= n1Len; n1z /= n1Len
  const d1 = -(n1x * p0x + n1y * p0y + n1z * p0z)

  const dq0 = n1x * q0x + n1y * q0y + n1z * q0z + d1
  const dq1 = n1x * q1x + n1y * q1y + n1z * q1z + d1
  const dq2 = n1x * q2x + n1y * q2y + n1z * q2z + d1
  if ((dq0 > eps && dq1 > eps && dq2 > eps) || (dq0 < -eps && dq1 < -eps && dq2 < -eps)) return false

  // Intersection line direction D = n1 x n2
  const dx = n1y * n2z - n1z * n2y
  const dy = n1z * n2x - n1x * n2z
  const dz = n1x * n2y - n1y * n2x
  const dLen = Math.hypot(dx, dy, dz)

  // Coplanar or nearly-parallel planes (Float32 precision noise): check 2D overlap only if within coplanar slab
  if (dLen < 1e-5 || (Math.abs(dp0) <= eps && Math.abs(dp1) <= eps && Math.abs(dp2) <= eps)) {
    const slab = 1e-6
    if ((dp0 > slab && dp1 > slab && dp2 > slab) || (dp0 < -slab && dp1 < -slab && dp2 < -slab)) return false
    if ((dq0 > slab && dq1 > slab && dq2 > slab) || (dq0 < -slab && dq1 < -slab && dq2 < -slab)) return false
    const ax = Math.abs(n2x), ay = Math.abs(n2y), az = Math.abs(n2z)
    if (ax >= ay && ax >= az) return coplanarTriTri2D(p0y, p0z, p1y, p1z, p2y, p2z, q0y, q0z, q1y, q1z, q2y, q2z)
    if (ay >= ax && ay >= az) return coplanarTriTri2D(p0x, p0z, p1x, p1z, p2x, p2z, q0x, q0z, q1x, q1z, q2x, q2z)
    return coplanarTriTri2D(p0x, p0y, p1x, p1y, p2x, p2y, q0x, q0y, q1x, q1y, q2x, q2y)
  }

  // Project onto dominant axis of D
  const adx = Math.abs(dx), ady = Math.abs(dy), adz = Math.abs(dz)
  const vp0 = adx >= ady && adx >= adz ? p0x : ady >= adz ? p0y : p0z
  const vp1 = adx >= ady && adx >= adz ? p1x : ady >= adz ? p1y : p1z
  const vp2 = adx >= ady && adx >= adz ? p2x : ady >= adz ? p2y : p2z
  const vq0 = adx >= ady && adx >= adz ? q0x : ady >= adz ? q0y : q0z
  const vq1 = adx >= ady && adx >= adz ? q1x : ady >= adz ? q1y : q1z
  const vq2 = adx >= ady && adx >= adz ? q2x : ady >= adz ? q2y : q2z

  const interval = (v0, v1, v2, s0, s1, s2) => {
    const z0 = Math.abs(s0) <= eps ? 0 : s0
    const z1 = Math.abs(s1) <= eps ? 0 : s1
    const z2 = Math.abs(s2) <= eps ? 0 : s2
    const pts = []
    if (z0 === 0) pts.push(v0)
    if (z1 === 0) pts.push(v1)
    if (z2 === 0) pts.push(v2)
    if (z0 * z1 < 0) pts.push(v0 + (v1 - v0) * (z0 / (z0 - z1)))
    if (z1 * z2 < 0) pts.push(v1 + (v2 - v1) * (z1 / (z1 - z2)))
    if (z2 * z0 < 0) pts.push(v2 + (v0 - v2) * (z2 / (z2 - z0)))
    let lo = Infinity, hi = -Infinity
    for (let i = 0; i < pts.length; i++) {
      if (pts[i] < lo) lo = pts[i]
      if (pts[i] > hi) hi = pts[i]
    }
    return [lo, hi]
  }
  const [t1Lo, t1Hi] = interval(vp0, vp1, vp2, dp0, dp1, dp2)
  const [t2Lo, t2Hi] = interval(vq0, vq1, vq2, dq0, dq1, dq2)
  return t1Hi >= t2Lo - eps && t2Hi >= t1Lo - eps
}

function checkSelfIntersection(model, label) {
  const { positions: p, faces: f } = model
  const F = f.length / 3
  const aabb = new Float32Array(F * 6)
  let sumExtent = 0
  for (let fi = 0; fi < F; fi++) {
    const o = fi * 3, a = f[o] * 3, b = f[o + 1] * 3, c = f[o + 2] * 3
    const minX = Math.min(p[a], p[b], p[c]), maxX = Math.max(p[a], p[b], p[c])
    const minY = Math.min(p[a + 1], p[b + 1], p[c + 1]), maxY = Math.max(p[a + 1], p[b + 1], p[c + 1])
    const minZ = Math.min(p[a + 2], p[b + 2], p[c + 2]), maxZ = Math.max(p[a + 2], p[b + 2], p[c + 2])
    const bo = fi * 6
    aabb[bo] = minX; aabb[bo + 1] = maxX
    aabb[bo + 2] = minY; aabb[bo + 3] = maxY
    aabb[bo + 4] = minZ; aabb[bo + 5] = maxZ
    sumExtent += Math.max(maxX - minX, maxY - minY, maxZ - minZ)
  }

  const cell = Math.max(0.06, Math.min(0.45, (sumExtent / Math.max(1, F)) * 2.0))
  const invCell = 1 / cell
  const grid = new Map()
  const oversized = []
  for (let fi = 0; fi < F; fi++) {
    const bo = fi * 6
    const ix0 = Math.floor(aabb[bo] * invCell), ix1 = Math.floor(aabb[bo + 1] * invCell)
    const iy0 = Math.floor(aabb[bo + 2] * invCell), iy1 = Math.floor(aabb[bo + 3] * invCell)
    const iz0 = Math.floor(aabb[bo + 4] * invCell), iz1 = Math.floor(aabb[bo + 5] * invCell)
    if ((ix1 - ix0 + 1) * (iy1 - iy0 + 1) * (iz1 - iz0 + 1) > 125) {
      oversized.push(fi)
      continue
    }
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const hk = ((Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0)
          let bucket = grid.get(hk)
          if (!bucket) { bucket = []; grid.set(hk, bucket) }
          bucket.push(fi)
        }
      }
    }
  }

  const checked = new Uint32Array(F)
  let stamp = 1
  const testPair = (fi, fj) => {
    const bo1 = fi * 6, bo2 = fj * 6
    if (aabb[bo1 + 1] < aabb[bo2] || aabb[bo1] > aabb[bo2 + 1] ||
        aabb[bo1 + 3] < aabb[bo2 + 2] || aabb[bo1 + 2] > aabb[bo2 + 3] ||
        aabb[bo1 + 5] < aabb[bo2 + 4] || aabb[bo1 + 4] > aabb[bo2 + 5]) return
    const o1 = fi * 3, o2 = fj * 3
    const a0 = f[o1], a1 = f[o1 + 1], a2 = f[o1 + 2]
    const b0 = f[o2], b1 = f[o2 + 1], b2 = f[o2 + 2]
    let shared = 0
    let sa = -1, sb = -1
    if (a0 === b0 || a0 === b1 || a0 === b2) { shared++; sa = a0 }
    if (a1 === b0 || a1 === b1 || a1 === b2) { shared++; sa = a1 }
    if (a2 === b0 || a2 === b1 || a2 === b2) { shared++; sa = a2 }
    if (shared >= 2) return
    if (shared === 1) {
      const [pA, pB] = a0 === sa ? [a1, a2] : a1 === sa ? [a0, a2] : [a0, a1]
      const [qA, qB] = b0 === sa ? [b1, b2] : b1 === sa ? [b0, b2] : [b0, b1]
      const hit1 = segTriIntersect(
        p[pA * 3], p[pA * 3 + 1], p[pA * 3 + 2],
        p[pB * 3], p[pB * 3 + 1], p[pB * 3 + 2],
        p[b0 * 3], p[b0 * 3 + 1], p[b0 * 3 + 2],
        p[b1 * 3], p[b1 * 3 + 1], p[b1 * 3 + 2],
        p[b2 * 3], p[b2 * 3 + 1], p[b2 * 3 + 2],
      )
      const hit2 = segTriIntersect(
        p[qA * 3], p[qA * 3 + 1], p[qA * 3 + 2],
        p[qB * 3], p[qB * 3 + 1], p[qB * 3 + 2],
        p[a0 * 3], p[a0 * 3 + 1], p[a0 * 3 + 2],
        p[a1 * 3], p[a1 * 3 + 1], p[a1 * 3 + 2],
        p[a2 * 3], p[a2 * 3 + 1], p[a2 * 3 + 2],
      )
      assert.ok(!hit1 && !hit2, `${label}: vertex-adjacent triangle intersection between faces ${fi} and ${fj}`)
      return
    }
    assert.ok(!mollerTriTri(p, a0, a1, a2, b0, b1, b2), `${label}: 3D triangle-triangle intersection between faces ${fi} and ${fj}`)
  }

  for (const bucket of grid.values()) {
    for (let u = 0; u < bucket.length; u++) {
      const fi = bucket[u]
      for (let v = u + 1; v < bucket.length; v++) {
        const fj = bucket[v]
        if (fi === fj) continue
        testPair(fi, fj)
      }
    }
  }
  for (const fi of oversized) {
    stamp++
    checked[fi] = stamp
    for (let fj = 0; fj < F; fj++) {
      if (checked[fj] === stamp) continue
      checked[fj] = stamp
      testPair(fi, fj)
    }
  }
}

function validateMesh3D(model, label, opts = {}) {
  validateManifold(model, label, opts)
  checkSelfIntersection(model, label)
}

test('3D manifold, orientation, Euler characteristic and zero self-intersection across all 249 original and reduced knots in Classic', () => {
  for (const k of knots) {
    const raw = parse(k.word)
    const orig = build(raw, { ...defaults, layout: 'Classic', resolution: 1 })
    validateMesh3D(orig, `${k.id} original Classic`)
    const red = geometry(raw, { ...defaults, layout: 'Classic', resolution: 1 }, k.genus)
    validateMesh3D(red, `${k.id} reduced Classic`)
  }
})

test('3D manifold and zero self-intersection across all 8 layouts for cross-disk reduced words, mixed-parity and high-strand Fan', () => {
  const ninetyFive = knots.find((k) => k.id === '9_35')
  const fiveTwo = knots.find((k) => k.id === '5_2')
  assert.ok(ninetyFive && fiveTwo)

  const reps = [
    ['9_35 reduced', parse(ninetyFive.word), ninetyFive.genus],
    ['5_2 reduced', parse(fiveTwo.word), fiveTwo.genus],
    ['A2B3', parse('A2B3'), undefined],
    ['high-strand Fan 8', parse('ABCDEFG'), undefined],
  ]

  for (const layout of layouts) {
    for (const [name, raw, genus] of reps) {
      const m = geometry(raw, { ...defaults, layout, resolution: 2 }, genus)
      const g = buffers(m)
      assert.ok(g.boundingRadius > 0 && Number.isFinite(g.boundingRadius), `${name} ${layout}: valid boundingRadius`)
      validateMesh3D(m, `${name} (${layout})`)
    }
  }
  for (const layout of ['Classic', 'Fan']) {
    const m = geometry(parse(ninetyFive.word), { ...defaults, layout, resolution: 1, smooth: 2, refine: 1 }, ninetyFive.genus)
    validateMesh3D(m, `9_35 reduced smoothed+refined (${layout})`)
  }
})

test('multi-strand mixed-twist-parity words and extreme high-twist meshes have zero degenerate triangles', () => {
  for (const word of ['A2B3', 'A3B2', 'A2b3c2']) {
    const m = build(parse(word), { ...defaults, resolution: 2 })
    const g = buffers(m)
    assert.ok(g.vertexBytes > 0)
    validateMesh3D(m, `mixed parity ${word}`)
  }

  for (const word of ['A4096', 'a4096']) {
    const m = build(parse(word), { ...defaults, resolution: 1 })
    const g = buffers(m)
    assert.ok(g.faces.length > 0 && g.vertexBytes > 0)
    validateManifold(m, `extreme ${word}`, { checkFolded: false })
  }
})
