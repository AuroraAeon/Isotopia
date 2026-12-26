import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { parse, surface } from '../src/math/braid.ts'
import { reduceBands } from '../src/math/reduce.ts'
import { computeBraidEditDiff, computeDiffVertexWeights } from '../src/math/braidDiff.ts'
import { build, defaults, layouts } from '../src/mesh/model.ts'
import { buffers } from '../src/mesh/buffers.ts'
import {
  buildLayoutMorph,
  detectMeshSelfIntersection,
  extractMorphPose,
  sampleMorphFrame,
} from '../src/mesh/morph.ts'

const { knots } = JSON.parse(readFileSync(new URL('../src/catalog.json', import.meta.url), 'utf8'))

const glideE = (t) => {
  const s = t * t * t * (10 - 15 * t + 6 * t * t)
  return s + 0.08 * Math.sin(Math.PI * s) * (1 - s)
}

function assertFiniteUnitNormals(arr, label) {
  assert.equal(arr.length % 3, 0, `${label}: length divisible by 3`)
  for (let i = 0; i < arr.length; i += 3) {
    const nx = arr[i], ny = arr[i + 1], nz = arr[i + 2]
    assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz), `${label}: finite normal at ${i}`)
    const len = Math.hypot(nx, ny, nz)
    assert.ok(Math.abs(len - 1) < 1e-4, `${label}: unit normal len=${len} at ${i}`)
  }
}

test('R3: Disk-band layout identity, legacy Tapered mapping, and planar disks for n = 1..6 & reduced cross-disk knots', () => {
  assert.equal(layouts[1], 'Disk-band')
  assert.equal(layouts.length, 8)

  // Legacy 'Tapered' maps cleanly to 'Disk-band'
  const mNew = build(parse('AAA'), { ...defaults, layout: 'Disk-band' })
  const mLegacy = build(parse('AAA'), { ...defaults, layout: 'Tapered' })
  assert.equal(mNew.positions.length, mLegacy.positions.length)
  assert.deepEqual(Array.from(mNew.positions), Array.from(mLegacy.positions))
  assert.ok(mNew.surfaceInfo && mNew.surfaceInfo.n === 2 && mNew.surfaceInfo.bands.length === 3)

  // n = 1 single flat circular disk at z = 0, radius = 1, normal = (0,0,1)
  {
    const m1Exact = build(parse(''), { ...defaults, layout: 'Disk-band', smooth: 0 })
    let maxRExact = 0
    for (let v = 0; v < m1Exact.positions.length / 3; v++) {
      maxRExact = Math.max(maxRExact, Math.hypot(m1Exact.positions[v * 3], m1Exact.positions[v * 3 + 1]))
    }
    assert.ok(Math.abs(maxRExact - 1) < 1e-5, `n=1 Disk-band unrelaxed radius must be 1 (maxR=${maxRExact})`)

    const g1 = buffers(build(parse(''), { ...defaults, layout: 'Disk-band' }))
    assert.equal(g1.chi, 1)
    let maxZ = 0, maxR = 0
    for (let v = 0; v < g1.positions.length / 3; v++) {
      const x = g1.positions[v * 3], y = g1.positions[v * 3 + 1], z = g1.positions[v * 3 + 2]
      maxZ = Math.max(maxZ, Math.abs(z))
      maxR = Math.max(maxR, Math.hypot(x, y))
      assert.ok(Math.abs(g1.normals[v * 3]) < 1e-5)
      assert.ok(Math.abs(g1.normals[v * 3 + 1]) < 1e-5)
      assert.ok(Math.abs(Math.abs(g1.normals[v * 3 + 2]) - 1) < 1e-5)
    }
    assert.ok(maxZ < 1e-6, `n=1 Disk-band must be flat at z=0 (maxZ=${maxZ})`)
    assert.ok(Math.abs(maxR - 1) < 1e-2, `n=1 Disk-band radius must stay ~1 (maxR=${maxR})`)
  }

  // n = 2..6 including AAA, A3, AAABaB, ABCDE, 6:, and reduced 9_35
  const k935 = knots.find((k) => k.id === '9_35')
  const raw935 = parse(k935.word)
  const red935 = surface(
    raw935.n,
    reduceBands(raw935.generators, raw935.n, k935.genus).bands.map((b) => ({ i: b.i, j: b.j, twist: b.sign })),
  )

  const cases = [
    ['AAA (n=2)', parse('AAA'), defaults],
    ['A3 (n=2, multi-twist)', parse('A3'), defaults],
    ['AAABaB (n=3)', parse('AAABaB'), defaults],
    ['ABCDE (n=6)', parse('ABCDE'), defaults],
    ['6: (n=6 empty)', parse('6:'), defaults],
    ['9_35 reduced (cross-disk)', red935, defaults],
  ]

  for (const [label, s, baseOpts] of cases) {
    const opts = { ...baseOpts, layout: 'Disk-band' }
    const model = build(s, opts)
    const g = buffers(model)
    assertFiniteUnitNormals(g.normals, `${label} surface normals`)
    assertFiniteUnitNormals(g.tube.normals, `${label} tube normals`)
    assert.equal(model.chi, s.n - s.bands.length, `${label}: chi = n - m`)

    const gap = 1.42 * opts.height
    const V = model.positions.length / 3
    const F = model.faces.length / 3
    const hasBand = new Uint8Array(V)
    const vertDisk = new Int32Array(V).fill(-1)
    for (let fi = 0; fi < F; fi++) {
      const tag = model.owner[fi]
      const o = fi * 3
      for (let j = 0; j < 3; j++) {
        const v = model.faces[o + j]
        if (tag >= 0) hasBand[v] = 1
        else if (vertDisk[v] === -1) vertDisk[v] = -tag - 1
      }
    }
    const isBound = new Uint8Array(V)
    for (const loop of model.loops) for (const v of loop) isBound[v] = 1

    // All interior disk vertices must lie strictly on z = z_d
    let maxInteriorDz = 0
    for (let v = 0; v < V; v++) {
      if (hasBand[v] || isBound[v] || vertDisk[v] < 0) continue
      const d = vertDisk[v]
      const zd = ((s.n - 1) / 2 - d) * gap
      const dz = Math.abs(model.positions[v * 3 + 2] - zd)
      if (dz > maxInteriorDz) maxInteriorDz = dz
    }
    assert.ok(maxInteriorDz < 1e-5, `${label}: interior disk vertices not planar (maxDz=${maxInteriorDz})`)

    const rep = detectMeshSelfIntersection(model)
    assert.ok(rep.ok, `${label}: Disk-band self-intersection detected: ${rep.reason}`)
  }
})

test('R4.1: computeBraidEditDiff local-diff vs global fallback rules and edge cases', () => {
  // Valid local-diff: same n, same m, >= 45% match, reduced=false
  {
    const prev = parse('AAA')
    const next = parse('aAA')
    const d = computeBraidEditDiff(prev, next, false)
    assert.equal(d.mode, 'local-diff')
    assert.equal(d.matchedCount, 2)
    assert.equal(d.totalBands, 3)
    assert.deepEqual([...d.changedBands], [0])
  }
  {
    const prev = parse('AAABaB')
    const next = parse('AAabaB')
    const d = computeBraidEditDiff(prev, next, false)
    assert.equal(d.mode, 'local-diff')
    assert.equal(d.matchedCount, 4)
    assert.deepEqual([...d.changedBands], [2, 3])
  }

  // Global fallbacks
  assert.equal(computeBraidEditDiff(parse('AAA'), parse('aAA'), true).mode, 'global', 'reduced=true')
  assert.equal(computeBraidEditDiff(parse('AAA'), parse('AAB'), false).mode, 'global', 'strand count change')
  assert.equal(computeBraidEditDiff(parse('AAA'), parse('AAAA'), false).mode, 'global', 'band insertion')
  assert.equal(computeBraidEditDiff(parse('AAAA'), parse('AAA'), false).mode, 'global', 'band deletion')
  assert.equal(computeBraidEditDiff(parse('AAA'), parse('aaa'), false).mode, 'global', '0% match')
  assert.equal(computeBraidEditDiff(parse('Ab'), parse('aB'), false).mode, 'global', '0% match')
  assert.equal(computeBraidEditDiff(parse('AAAB'), parse('aaab'), false).mode, 'global', '25% < 45%')
  assert.equal(computeBraidEditDiff(parse('AAA'), parse('AAA'), false).mode, 'global', '0 changed bands')
  assert.equal(computeBraidEditDiff(parse(''), parse(''), false).mode, 'global', 'empty braid')

  // Extreme (> 512 bands)
  const huge = parse('A'.repeat(513))
  const hugeEdit = parse('a' + 'A'.repeat(512))
  assert.equal(computeBraidEditDiff(huge, hugeEdit, false).mode, 'global', '> 512 bands')

  // Corrupt/null inputs never throw
  assert.equal(computeBraidEditDiff(null, parse('AAA'), false).mode, 'global')
  assert.equal(computeBraidEditDiff(parse('AAA'), null, false).mode, 'global')
  assert.equal(computeBraidEditDiff({ n: 2, bands: [{ i: 0, j: 2, twist: 1 }] }, parse('A'), false).mode, 'global')
})

test('R4.1: computeDiffVertexWeights assigns 1.0 to changed bands, 0.0 to unchanged bands, feathers disks, and maps tubeWeights', () => {
  const prev = parse('AAABaB')
  const next = parse('aAABaB')
  const diff = computeBraidEditDiff(prev, next, false)
  assert.equal(diff.mode, 'local-diff')

  const g = buffers(build(prev, { ...defaults, layout: 'Disk-band' }))
  const { surfaceWeights, tubeWeights } = computeDiffVertexWeights(g, diff.changedBands, diff.totalBands)
  assert.equal(surfaceWeights.length, g.positions.length / 3)
  assert.equal(tubeWeights.length, g.tube.vertices.length / 3)

  const changedBandVerts = new Set()
  const unchangedBandVerts = new Set()
  for (let fi = 0; fi < g.faces.length / 3; fi++) {
    const tag = g.owner[fi]
    if (tag < 0) continue
    const o = fi * 3
    for (let j = 0; j < 3; j++) {
      if (diff.changedBands.has(tag)) changedBandVerts.add(g.faces[o + j])
      else unchangedBandVerts.add(g.faces[o + j])
    }
  }
  for (const v of changedBandVerts) {
    assert.equal(surfaceWeights[v], 1, `changed band vertex ${v} must have weight 1.0`)
  }
  for (const v of unchangedBandVerts) {
    if (!changedBandVerts.has(v)) {
      assert.equal(surfaceWeights[v], 0, `unchanged band vertex ${v} must have weight 0.0`)
    }
  }

  let hasFeathered = false
  for (let i = 0; i < surfaceWeights.length; i++) {
    assert.ok(surfaceWeights[i] >= 0 && surfaceWeights[i] <= 1, 'surface weight in [0,1]')
    if (surfaceWeights[i] > 0.05 && surfaceWeights[i] < 0.95) hasFeathered = true
  }
  assert.ok(hasFeathered, 'disk rim vertices near edited port should feather smoothly')

  // Verify tubeWeights lockstep mapping with surface loop weights
  let sampleIdx = 0
  const sides = g.tube.sides
  let sawSolidTube = false, sawFadingTube = false
  for (const loop of g.loops) {
    for (let k = 0; k < loop.length; k++, sampleIdx++) {
      const expected = surfaceWeights[loop[k]]
      const actual = tubeWeights[sampleIdx * sides]
      assert.ok(Math.abs(actual - expected) < 1e-6, 'tubeWeights must match loop vertex surfaceWeights')
      if (actual === 0) sawSolidTube = true
      if (actual === 1) sawFadingTube = true
    }
  }
  assert.ok(sawSolidTube && sawFadingTube, 'tube must have both solid (0) and fading (1) zones')

  // Corrupt/empty geometry does not throw
  const emptyWeights = computeDiffVertexWeights(
    { positions: new Float32Array(0), faces: new Uint32Array(0), owner: new Int32Array(0), loops: [], tube: { vertices: new Float32Array(0), sides: 0 }, radius: 0 },
    new Set([0]),
    3,
  )
  assert.equal(emptyWeights.surfaceWeights.length, 0)
  assert.equal(emptyWeights.tubeWeights.length, 0)
})

test('R4.2: collision-free continuous morphing across all 8 layouts, dense t sampling, mid-morph interruption, and frame speed', () => {
  const layoutPairs = [
    ['Classic', 'Disk-band'],
    ['Disk-band', 'Domes'],
    ['Domes', 'Circular braid'],
    ['Circular braid', 'Fan'],
    ['Fan', 'Petals'],
    ['Petals', 'Ribbon'],
    ['Ribbon', 'Drum'],
    ['Drum', 'Classic'],
    ['Disk-band', 'Fan'],
    ['Disk-band', 'Drum'],
    ['Disk-band', 'Ribbon'],
  ]

  const k935 = knots.find((k) => k.id === '9_35')
  const raw935 = parse(k935.word)
  const red935 = surface(
    raw935.n,
    reduceBands(raw935.generators, raw935.n, k935.genus).bands.map((b) => ({ i: b.i, j: b.j, twist: b.sign })),
  )

  const surfaces = [
    ['AAA', parse('AAA')],
    ['AbAb', parse('AbAb')],
    ['9_35 reduced', red935],
  ]

  for (const [sName, surf] of surfaces) {
    for (const [fromL, toL] of layoutPairs) {
      const fromShape = { ...defaults, layout: fromL, resolution: 1 }
      const toShape = { ...defaults, layout: toL, resolution: 1 }
      const morph = buildLayoutMorph(surf, fromShape, toShape)
      assert.equal(morph.keyframeCount, 9, 'K=8 -> 9 keyframes')

      const base = morph.base
      const outPos = new Float32Array(base.positions.length)
      const outNorm = new Float32Array(base.normals.length)
      const outTubePos = new Float32Array(base.tube.vertices.length)
      const outTubeNorm = new Float32Array(base.tube.normals.length)

      // Check fixed topology across all keyframes
      for (let k = 0; k < morph.keyframeCount; k++) {
        const kf = morph.keyframes[k]
        assert.equal(kf.positions.length, base.positions.length, `${sName} ${fromL}->${toL} kf ${k}: fixed positions length`)
        assert.equal(kf.tubeVertices.length, base.tube.vertices.length, `${sName} ${fromL}->${toL} kf ${k}: fixed tube length`)
      }

      // Densely sample along actual runtime glide E(t)
      const steps = 16
      for (let i = 0; i <= steps; i++) {
        const u = glideE(i / steps)
        const bounds = sampleMorphFrame(morph, u, outPos, outNorm, outTubePos, outTubeNorm)
        assert.ok(Number.isFinite(bounds.boundingRadius) && bounds.boundingRadius > 0)
        assertFiniteUnitNormals(outNorm, `${sName} ${fromL}->${toL} t=${u.toFixed(2)} surf norm`)
        assertFiniteUnitNormals(outTubeNorm, `${sName} ${fromL}->${toL} t=${u.toFixed(2)} tube norm`)

        const rep = detectMeshSelfIntersection(
          { positions: outPos, faces: base.faces, loops: base.loops, radius: base.radius },
          { vertices: outTubePos, sides: base.tube.sides },
        )
        assert.ok(rep.ok, `${sName} ${fromL}->${toL} at t=${u.toFixed(2)}: ${rep.reason}`)
      }
    }
  }

  // Mid-morph interruption test: Classic -> Fan interrupted at t=0.45 by Petals
  {
    const surf = parse('AbAb')
    const morph1 = buildLayoutMorph(surf, { ...defaults, layout: 'Classic', resolution: 1 }, { ...defaults, layout: 'Fan', resolution: 1 })
    const pose = extractMorphPose(morph1, 0.45)
    const morph2 = buildLayoutMorph(surf, pose, { ...defaults, layout: 'Petals', resolution: 1 })

    const base2 = morph2.base
    const outPos = new Float32Array(base2.positions.length)
    const outNorm = new Float32Array(base2.normals.length)
    const outTubePos = new Float32Array(base2.tube.vertices.length)
    const outTubeNorm = new Float32Array(base2.tube.normals.length)

    for (let i = 0; i <= 10; i++) {
      const u = i / 10
      sampleMorphFrame(morph2, u, outPos, outNorm, outTubePos, outTubeNorm)
      const rep = detectMeshSelfIntersection(
        { positions: outPos, faces: base2.faces, loops: base2.loops, radius: base2.radius },
        { vertices: outTubePos, sides: base2.tube.sides },
      )
      assert.ok(rep.ok, `Interrupted morph (Classic->Fan->Petals) at u=${u}: ${rep.reason}`)
    }
  }

  // refine > 0 policy check & frame interpolation performance (< 2ms/frame)
  {
    const morphRef = buildLayoutMorph(
      parse('AAA'),
      { ...defaults, layout: 'Classic', resolution: 2, refine: 2 },
      { ...defaults, layout: 'Fan', resolution: 2, refine: 2 },
    )
    assert.ok(morphRef.morphRefine <= 1, 'morphRefine capped at <= 1')
    assert.ok(morphRef.finalRefined !== undefined, 'finalRefined generated when toShape.refine > morphRefine')

    const base = morphRef.base
    const outPos = new Float32Array(base.positions.length)
    const outNorm = new Float32Array(base.normals.length)
    const outTubePos = new Float32Array(base.tube.vertices.length)
    const outTubeNorm = new Float32Array(base.tube.normals.length)

    const t0 = performance.now()
    const iters = 60
    for (let i = 0; i < iters; i++) {
      sampleMorphFrame(morphRef, (i % 59) / 59, outPos, outNorm, outTubePos, outTubeNorm)
    }
    const avgMs = (performance.now() - t0) / iters
    assert.ok(avgMs < 2.0, `sampleMorphFrame too slow: ${avgMs.toFixed(3)}ms/frame`)
  }
})
