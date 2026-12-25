import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse, surface } from '../src/math/braid.ts'
import { reduceBands } from '../src/math/reduce.ts'
import { build, defaults, layouts, maxFaces } from '../src/mesh/model.ts'
import { buffers } from '../src/mesh/buffers.ts'

function assertFiniteUnitNormals(arr, label) {
  assert.equal(arr.length % 3, 0, `${label}: length divisible by 3`)
  assert.ok(arr.length > 0, `${label}: non-empty normals`)
  for (let i = 0; i < arr.length; i += 3) {
    const nx = arr[i], ny = arr[i + 1], nz = arr[i + 2]
    assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz), `${label}: finite normal at ${i}`)
    const len = Math.hypot(nx, ny, nz)
    assert.ok(Math.abs(len - 1) < 1e-4, `${label}: unit normal length ${len} at ${i}`)
  }
}

function assertFiniteArray(arr, label) {
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `${label}: finite value at ${i}`)
  }
}

test('defaults enable fairing without silent refinement and build() enforces maxFaces RangeError contract', () => {
  assert.ok(defaults.smooth >= 2, `expected defaults.smooth >= 2, got ${defaults.smooth}`)
  assert.equal(defaults.refine, 0, 'defaults.refine must stay 0')

  const large = parse('A4096')
  const ok = build(large, { ...defaults, resolution: 1 })
  assert.ok(ok.faces.length / 3 <= maxFaces, 'A4096 at resolution=1 fits within maxFaces')

  assert.throws(
    () => build(large, { ...defaults, resolution: 1, refine: 1 }),
    (err) => err instanceof RangeError && /Mesh budget exceeded/i.test(err.message),
  )
})

test('buffers() transfers distinct ArrayBuffers, valid unit normals, and smooth circular tubes', () => {
  for (const word of ['AAA', 'AbAb', 'AbAbAb', 'AbAbb', 'AABaBBCbbDcBDC']) {
    const model = build(parse(word), defaults)
    const g = buffers(model)

    const underlying = [
      g.positions.buffer,
      g.faces.buffer,
      g.normals.buffer,
      g.owner.buffer,
      g.ao.buffer,
      g.field.buffer,
      g.tube.vertices.buffer,
      g.tube.normals.buffer,
      g.tube.faces.buffer,
      g.tube.group.buffer,
      g.tube.ao.buffer,
      g.tube.field.buffer,
    ]
    assert.equal(new Set(underlying).size, underlying.length, `${word}: all transferred ArrayBuffers must be distinct`)
    assert.equal(g.ao.length, (g.positions.length / 3) * 2, `${word}: surface ao length matches 2 * vertex count`)
    assert.equal(g.tube.ao.length, (g.tube.vertices.length / 3) * 2, `${word}: tube ao length matches 2 * vertex count`)
    assert.equal(g.field.length, (g.positions.length / 3) * 2, `${word}: surface field length matches 2 * vertex count`)
    assert.equal(g.tube.field.length, (g.tube.vertices.length / 3) * 2, `${word}: tube field length matches 2 * vertex count`)
    for (let i = 0; i < g.ao.length; i++) {
      assert.ok(Number.isFinite(g.ao[i]) && g.ao[i] >= 0.25 && g.ao[i] <= 1.0001, `${word}: valid surface ao[${i}]=${g.ao[i]}`)
    }
    for (let i = 0; i < g.tube.ao.length; i++) {
      assert.ok(Number.isFinite(g.tube.ao[i]) && g.tube.ao[i] >= 0.25 && g.tube.ao[i] <= 1.0001, `${word}: valid tube ao[${i}]=${g.tube.ao[i]}`)
    }
    for (let i = 0; i < g.field.length; i++) {
      assert.ok(Number.isFinite(g.field[i]) && g.field[i] >= 0 && g.field[i] <= 1.0001, `${word}: valid surface field[${i}]=${g.field[i]}`)
    }
    for (let i = 0; i < g.tube.field.length; i++) {
      assert.ok(Number.isFinite(g.tube.field[i]) && g.tube.field[i] >= 0 && g.tube.field[i] <= 1.0001, `${word}: valid tube field[${i}]=${g.tube.field[i]}`)
    }
    assert.equal(g.tube.group.length, g.tube.vertices.length / 3, `${word}: tube.group length matches vertex count`)
    assert.ok(g.tube.sides >= 12, `${word}: expected smooth circular tube sides >= 12, got ${g.tube.sides}`)
    assert.ok(Number.isFinite(g.boundingRadius) && g.boundingRadius > 0, `${word}: valid boundingRadius`)

    for (let i = 0; i < g.tube.group.length; i++) {
      assert.ok(g.tube.group[i] < g.loops.length, `${word}: valid tube component id at ${i}`)
    }

    assertFiniteArray(g.positions, `${word} positions`)
    assertFiniteArray(g.tube.vertices, `${word} tube.vertices`)
    assertFiniteUnitNormals(g.normals, `${word} surface normals`)
    assertFiniteUnitNormals(g.tube.normals, `${word} tube normals`)
  }
})

test('relax() + buffers() yields finite, NaN-free geometry and unit normals across fairing/twist edge cases', () => {
  const cases = [
    ['AAA', { ...defaults, smooth: 0 }],
    ['AbAb', { ...defaults, smooth: 0 }],
    ['AAA', { ...defaults, smooth: 8, repulsion: 0 }],
    ['AbAb', { ...defaults, smooth: 8, repulsion: 0 }],
    ['AABaBBCbbDcBDC', { ...defaults, smooth: 8, repulsion: 0 }],
    ['A8', defaults],
    ['A8', { ...defaults, smooth: 0 }],
    ['A8', { ...defaults, smooth: 8, repulsion: 0 }],
    ['', defaults],
    ['4:', defaults],
  ]

  for (const [word, opts] of cases) {
    const label = `${word || 'empty'} (smooth=${opts.smooth}, rep=${opts.repulsion})`
    const model = build(parse(word), opts)
    const g = buffers(model)

    assert.ok(g.positions.length > 0 && g.faces.length > 0, `${label}: non-empty surface`)
    assert.ok(g.tube.vertices.length > 0 && g.tube.faces.length > 0, `${label}: non-empty tube`)
    assert.ok(Number.isFinite(g.boundingRadius) && g.boundingRadius > 0, `${label}: finite boundingRadius`)
    assert.ok(Number.isFinite(model.timings.smoothMs) && model.timings.smoothMs >= 0, `${label}: finite smoothMs`)
    assert.ok(Number.isFinite(g.timings.bufferMs) && g.timings.bufferMs >= 0, `${label}: finite bufferMs`)

    assertFiniteArray(g.positions, `${label} positions`)
    assertFiniteArray(g.tube.vertices, `${label} tube.vertices`)
    assertFiniteUnitNormals(g.normals, `${label} surface normals`)
    assertFiniteUnitNormals(g.tube.normals, `${label} tube normals`)
  }
})

function segTriHit(p, s0, s1, t0, t1, t2) {
  const a0 = s0 * 3, a1 = s1 * 3, b0 = t0 * 3, b1 = t1 * 3, b2 = t2 * 3
  const dx = p[a1] - p[a0], dy = p[a1 + 1] - p[a0 + 1], dz = p[a1 + 2] - p[a0 + 2]
  const e1x = p[b1] - p[b0], e1y = p[b1 + 1] - p[b0 + 1], e1z = p[b1 + 2] - p[b0 + 2]
  const e2x = p[b2] - p[b0], e2y = p[b2 + 1] - p[b0 + 1], e2z = p[b2 + 2] - p[b0 + 2]
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
  const det = e1x * px + e1y * py + e1z * pz
  if (Math.abs(det) < 1e-12) return false
  const inv = 1 / det, tx = p[a0] - p[b0], ty = p[a0 + 1] - p[b0 + 1], tz = p[a0 + 2] - p[b0 + 2]
  const u = (tx * px + ty * py + tz * pz) * inv
  if (u < -1e-9 || u > 1 + 1e-9) return false
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x
  const v = (dx * qx + dy * qy + dz * qz) * inv
  if (v < -1e-9 || u + v > 1 + 1e-9) return false
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv
  return t >= -1e-9 && t <= 1 + 1e-9
}

test('relax() and conformal buffers() preserve embedding without adjacent self-intersections or folded edges', () => {
  const taperedKnobs = { width: 0.35, height: 1.65, bow: 1.6, taper: 0.8 }
  const cases = [
    ['AbAb Classic q=1 s=3', 'AbAb', { ...defaults, layout: 'Classic', resolution: 1, smooth: 3, repulsion: 1, ...taperedKnobs }],
    ['AbAb Fan q=2 s=3', 'AbAb', { ...defaults, layout: 'Fan', resolution: 2, smooth: 3, repulsion: 1, ...taperedKnobs }],
    ['AAA Classic q=1 s=3', 'AAA', { ...defaults, layout: 'Classic', resolution: 1, smooth: 3, repulsion: 1, ...taperedKnobs }],
    ['9_35 Classic q=1 s=0', 'AABaBBCbbDcBDC', { ...defaults, layout: 'Classic', resolution: 1, smooth: 0, repulsion: 0, ...taperedKnobs }],
    ['9_35 Tapered q=1 s=8 rep=0', 'AABaBBCbbDcBDC', { ...defaults, layout: 'Tapered', resolution: 1, smooth: 8, repulsion: 0 }],
    ['9_35 Petals q=1 s=8 rep=0', 'AABaBBCbbDcBDC', { ...defaults, layout: 'Petals', resolution: 1, smooth: 8, repulsion: 0, ...taperedKnobs }],
    ['AAA Ribbon q=1 s=8 rep=3', 'AAA', { ...defaults, layout: 'Ribbon', resolution: 1, smooth: 8, repulsion: 3, ...taperedKnobs }],
  ]

  for (const [label, word, opts] of cases) {
    const model = build(parse(word), opts)
    const geom = buffers(model)
    for (const [stage, net] of [['model', model], ['conformal', geom]]) {
      const { positions: p, faces: f } = net
      const V = p.length / 3, F = f.length / 3, stride = V + 1
      const directed = new Map()
      for (let fi = 0; fi < F; fi++) {
        const o = fi * 3
        for (const [u, v] of [[f[o], f[o + 1]], [f[o + 1], f[o + 2]], [f[o + 2], f[o]]]) directed.set(u * stride + v, fi)
        for (let fj = fi + 1; fj < F; fj++) {
          const o2 = fj * 3
          const a0 = f[o], a1 = f[o + 1], a2 = f[o + 2], b0 = f[o2], b1 = f[o2 + 1], b2 = f[o2 + 2]
          let shared = 0, sa = -1
          if (a0 === b0 || a0 === b1 || a0 === b2) { shared++; sa = a0 }
          if (a1 === b0 || a1 === b1 || a1 === b2) { shared++; sa = a1 }
          if (a2 === b0 || a2 === b1 || a2 === b2) { shared++; sa = a2 }
          if (shared !== 1) continue
          const [pA, pB] = a0 === sa ? [a1, a2] : a1 === sa ? [a0, a2] : [a0, a1]
          const [qA, qB] = b0 === sa ? [b1, b2] : b1 === sa ? [b0, b2] : [b0, b1]
          assert.ok(!segTriHit(p, pA, pB, b0, b1, b2) && !segTriHit(p, qA, qB, a0, a1, a2), `${label} (${stage}): adjacent self-intersection (${fi}, ${fj})`)
        }
      }
      for (const [k, fi] of directed) {
        const u = Math.floor(k / stride), v = k - u * stride
        const twin = directed.get(v * stride + u)
        if (twin === undefined || u >= v) continue
        const f1 = fi * 3, f2 = twin * 3
        const c1 = f[f1] !== u && f[f1] !== v ? f[f1] : f[f1 + 1] !== u && f[f1 + 1] !== v ? f[f1 + 1] : f[f1 + 2]
        const c2 = f[f2] !== u && f[f2] !== v ? f[f2] : f[f2 + 1] !== u && f[f2 + 1] !== v ? f[f2 + 1] : f[f2 + 2]
        const u3 = u * 3, v3 = v * 3, c1_3 = c1 * 3, c2_3 = c2 * 3
        const ex = p[v3] - p[u3], ey = p[v3 + 1] - p[u3 + 1], ez = p[v3 + 2] - p[u3 + 2]
        const d1x = p[c1_3] - p[u3], d1y = p[c1_3 + 1] - p[u3 + 1], d1z = p[c1_3 + 2] - p[u3 + 2]
        const d2x = p[c2_3] - p[u3], d2y = p[c2_3 + 1] - p[u3 + 1], d2z = p[c2_3 + 2] - p[u3 + 2]
        const n1x = ey * d1z - ez * d1y, n1y = ez * d1x - ex * d1z, n1z = ex * d1y - ey * d1x
        const n2x = d2y * ez - d2z * ey, n2y = d2z * ex - d2x * ez, n2z = d2x * ey - d2y * ex
        const dotN = (n1x * n2x + n1y * n2y + n1z * n2z) / (Math.hypot(n1x, n1y, n1z) * Math.hypot(n2x, n2y, n2z))
        if (dotN < -0.995) {
          const eLen2 = ex * ex + ey * ey + ez * ez
          const t1 = (d1x * ex + d1y * ey + d1z * ez) / eLen2
          const t2 = (d2x * ex + d2y * ey + d2z * ez) / eLen2
          const px1 = d1x - t1 * ex, py1 = d1y - t1 * ey, pz1 = d1z - t1 * ez
          const px2 = d2x - t2 * ex, py2 = d2y - t2 * ey, pz2 = d2z - t2 * ez
          assert.ok(px1 * px2 + py1 * py2 + pz1 * pz2 <= 0, `${label} (${stage}): folded interior edge (${u}, ${v})`)
        }
      }
    }
  }
})

function measureBoundarySmoothness(g) {
  let maxTurnDeg = 0
  let maxKappaR = 0
  const p = g.positions
  for (const loop of g.loops) {
    const L = loop.length
    if (L < 3) continue
    for (let k = 0; k < L; k++) {
      const i0 = loop[(k + L - 1) % L] * 3
      const i1 = loop[k] * 3
      const i2 = loop[(k + 1) % L] * 3
      const ax = p[i1] - p[i0], ay = p[i1 + 1] - p[i0 + 1], az = p[i1 + 2] - p[i0 + 2]
      const bx = p[i2] - p[i1], by = p[i2 + 1] - p[i1 + 1], bz = p[i2 + 2] - p[i1 + 2]
      const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz)
      if (la < 1e-12 || lb < 1e-12) continue
      const cosA = Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / (la * lb)))
      const angRad = Math.acos(cosA)
      const angDeg = angRad * (180 / Math.PI)
      const kappaR = (2 * Math.sin(angRad * 0.5) / ((la + lb) * 0.5)) * g.radius
      if (angDeg > maxTurnDeg) maxTurnDeg = angDeg
      if (kappaR > maxKappaR) maxKappaR = kappaR
    }
  }
  return { maxTurnDeg, maxKappaR }
}

test('port smoothness contract: continuous curvature without elbows across knots, smooth=0, and all 8 layouts', () => {
  const raw935 = parse('AABaBBCbbDcBDC')
  const red935 = surface(raw935.n, reduceBands(raw935.generators, raw935.n, 1).bands.map((b) => ({ i: b.i, j: b.j, twist: b.sign })))
  for (const [label, s, maxDeg, maxKr] of [
    ['AAA', parse('AAA'), 8.5, 0.30],
    ['AbAb', parse('AbAb'), 8.5, 0.30],
    ['AAABaB', parse('AAABaB'), 12.5, 0.45],
    ['9_35 reduced', red935, 12.5, 0.45],
  ]) {
    const g = buffers(build(s, defaults))
    const { maxTurnDeg, maxKappaR } = measureBoundarySmoothness(g)
    assert.ok(maxTurnDeg < maxDeg, `${label} (default): maxTurnDeg=${maxTurnDeg.toFixed(2)} >= ${maxDeg}`)
    assert.ok(maxKappaR < maxKr, `${label} (default): maxKappaR=${maxKappaR.toFixed(3)} >= ${maxKr}`)
  }

  for (const word of ['AAA', 'AbAb']) {
    const g = buffers(build(parse(word), { ...defaults, smooth: 0 }))
    const { maxTurnDeg, maxKappaR } = measureBoundarySmoothness(g)
    assert.ok(maxTurnDeg < 12.0, `${word} (smooth=0): maxTurnDeg=${maxTurnDeg.toFixed(2)} >= 12.0`)
    assert.ok(maxKappaR < 0.60, `${word} (smooth=0): maxKappaR=${maxKappaR.toFixed(3)} >= 0.60`)
  }

  for (const layout of layouts) {
    const g = buffers(build(parse('AbAb'), { ...defaults, layout }))
    const { maxKappaR } = measureBoundarySmoothness(g)
    assert.ok(maxKappaR < 0.75, `AbAb (${layout}): maxKappaR=${maxKappaR.toFixed(3)} >= 0.75`)
  }
})

test('3D helicoidal-saddle spatial balance contract: non-flat surfaces and distributed wire elevation', () => {
  for (const word of ['AAA', 'AbAb']) {
    const g = buffers(build(parse(word), defaults))
    const p = g.positions, f = g.faces
    let totalArea = 0, flatArea = 0
    for (let i = 0; i < f.length; i += 3) {
      const a = f[i] * 3, b = f[i + 1] * 3, c = f[i + 2] * 3
      const abx = p[b] - p[a], aby = p[b + 1] - p[a + 1], abz = p[b + 2] - p[a + 2]
      const acx = p[c] - p[a], acy = p[c + 1] - p[a + 1], acz = p[c + 2] - p[a + 2]
      const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx
      const len = Math.hypot(nx, ny, nz)
      totalArea += 0.5 * len
      if (len > 1e-12 && Math.abs(nz) / len > 0.96) flatArea += 0.5 * len
    }
    let totalLen = 0, flatLen = 0
    for (const loop of g.loops) {
      const L = loop.length
      for (let k = 0; k < L; k++) {
        const i0 = loop[k] * 3, i1 = loop[(k + 1) % L] * 3
        const dx = p[i1] - p[i0], dy = p[i1 + 1] - p[i0 + 1], dz = p[i1 + 2] - p[i0 + 2]
        const ds = Math.hypot(dx, dy, dz)
        if (ds < 1e-9) continue
        totalLen += ds
        if (Math.abs(dz) / ds < 0.08) flatLen += ds
      }
    }
    const flatSurfRatio = flatArea / Math.max(1e-12, totalArea)
    const flatWireRatio = flatLen / Math.max(1e-12, totalLen)
    assert.ok(flatSurfRatio < 0.28, `${word}: flatSurfRatio=${flatSurfRatio.toFixed(3)} >= 0.28`)
    assert.ok(flatWireRatio < 0.10, `${word}: flatWireRatio=${flatWireRatio.toFixed(3)} >= 0.10`)
  }
})
