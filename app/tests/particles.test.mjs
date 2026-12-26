import assert from 'node:assert/strict'
import test from 'node:test'
import { parse, surface } from '../src/math/braid.ts'
import { reduceBands } from '../src/math/reduce.ts'
import { computeBraidEditDiff, computeDiffVertexWeights } from '../src/math/braidDiff.ts'
import { build, defaults } from '../src/mesh/model.ts'
import { buffers } from '../src/mesh/buffers.ts'
import { initialLook } from '../src/view/style.ts'
import {
  DEFAULT_TRANSITION_TIMING,
  PARTICLE_BUDGET_CPU,
  PARTICLE_BUDGET_GPU,
  TRANSITION_SPEED_MAX,
  TRANSITION_SPEED_MIN,
  captureFlightSnapshot,
  computeTransitionSchedule,
  createParticleSeeds,
  evalParticleFlight,
  evalParticleVisibility,
  exponentFromSpeed,
  hexRgb,
  isLightGround,
  legibleColor,
  permuteParticleField,
  sampleDiffKnotField,
  sampleKnotField,
  sanitizeTransitionSpeed,
  sanitizeTransitionTiming,
  selectStratifiedIndices,
  speedFromExponent,
  transitionProfileFor,
} from '../src/view/particles.ts'

const LIGHT_GROUND = '#f3f4f1'
const DARK_GROUND = '#0e1318'

const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b

function makeGeometry(word, opts = defaults) {
  return buffers(build(parse(word), opts))
}

function makeDegenerateGeometry(overrides = {}) {
  return {
    positions: new Float32Array(0),
    faces: new Uint32Array(0),
    loops: [],
    owner: new Int32Array(0),
    radius: 0,
    quality: 1,
    parts: 0,
    chi: 0,
    genus: 0,
    buildTime: 0,
    timings: { parseMs: 0, reduceMs: 0, buildMs: 0, smoothMs: 0, refineMs: 0, bufferMs: 0, totalMs: 0 },
    tube: {
      vertices: new Float32Array(0),
      normals: new Float32Array(0),
      faces: new Uint32Array(0),
      group: new Uint16Array(0),
      ao: new Float32Array(0),
      field: new Float32Array(0),
      sides: 12,
    },
    normals: new Float32Array(0),
    ao: new Float32Array(0),
    field: new Float32Array(0),
    min: [0, 0, 0],
    max: [0, 0, 0],
    boundingRadius: 0,
    vertexBytes: 0,
    ...overrides,
  }
}

function assertAllFinite(arr, label) {
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `${label}: non-finite value ${arr[i]} at index ${i}`)
  }
}

test('transitionProfileFor: R2 > R3 duration and swirl invariants, none is zero, and returns fresh copies', () => {
  const r2 = transitionProfileFor('knot-switch')
  const r3Edit = transitionProfileFor('braid-edit')
  const r3Toggle = transitionProfileFor('reduction-toggle')
  const none = transitionProfileFor('none')

  assert.deepEqual(none, {
    flightSeconds: 0,
    staggerSeconds: 0,
    dissolveSeconds: 0,
    meshFadeOutSeconds: 0,
    settleSeconds: 0,
    swirl: 0,
  })

  for (const [name, p] of [['knot-switch', r2], ['braid-edit', r3Edit], ['reduction-toggle', r3Toggle]]) {
    for (const [k, v] of Object.entries(p)) {
      assert.ok(Number.isFinite(v) && v > 0, `${name}.${k} must be finite and > 0, got ${v}`)
    }
  }

  for (const r3 of [r3Edit, r3Toggle]) {
    assert.ok(r2.flightSeconds > r3.flightSeconds, 'R2 flightSeconds > R3')
    assert.ok(r2.staggerSeconds > r3.staggerSeconds, 'R2 staggerSeconds > R3')
    assert.ok(r2.dissolveSeconds > r3.dissolveSeconds, 'R2 dissolveSeconds > R3')
    assert.ok(r2.meshFadeOutSeconds > r3.meshFadeOutSeconds, 'R2 meshFadeOutSeconds > R3')
    assert.ok(r2.settleSeconds > r3.settleSeconds, 'R2 settleSeconds > R3')
    assert.ok(r2.swirl > r3.swirl, 'R2 swirl > R3')
  }

  // Returned profile must not alias internal constants
  r2.flightSeconds = 999
  assert.notEqual(transitionProfileFor('knot-switch').flightSeconds, 999)
})

test('createParticleSeeds & selectStratifiedIndices: deterministic lengths, bounds, uniqueness, and CPU budget', () => {
  assert.equal(PARTICLE_BUDGET_GPU, 20_000)
  assert.equal(PARTICLE_BUDGET_CPU, 5_000)

  const defaultSeeds = createParticleSeeds()
  assert.equal(defaultSeeds.length, PARTICLE_BUDGET_GPU * 4)

  const sA1 = createParticleSeeds(1200, 42)
  const sA2 = createParticleSeeds(1200, 42)
  const sB = createParticleSeeds(1200, 43)
  assert.equal(sA1.length, 1200 * 4)
  assert.deepEqual(sA1, sA2, 'identical seed yields deterministic output')
  assert.notDeepEqual(sA1, sB, 'distinct seed yields distinct output')
  for (let i = 0; i < sA1.length; i++) {
    assert.ok(Number.isFinite(sA1[i]) && sA1[i] >= 0 && sA1[i] < 1, `seed[${i}] out of [0, 1): ${sA1[i]}`)
  }
  assert.equal(createParticleSeeds(0).length, 0)

  const gpuField = {
    count: PARTICLE_BUDGET_GPU,
    pos: new Float32Array(PARTICLE_BUDGET_GPU * 4),
    col: new Float32Array(PARTICLE_BUDGET_GPU * 4),
    delay: new Float32Array(PARTICLE_BUDGET_GPU),
    boundingRadius: 1,
  }
  const picks1 = selectStratifiedIndices(gpuField, defaultSeeds, PARTICLE_BUDGET_CPU)
  const picks2 = selectStratifiedIndices(gpuField, defaultSeeds, PARTICLE_BUDGET_CPU)
  assert.equal(picks1.length, PARTICLE_BUDGET_CPU)
  assert.deepEqual(picks1, picks2, 'stratified selection must be deterministic')

  const seen = new Set()
  for (let i = 0; i < picks1.length; i++) {
    const idx = picks1[i]
    assert.ok(idx >= 0 && idx < gpuField.count, `index ${idx} out of [0, ${gpuField.count})`)
    assert.ok(!seen.has(idx), `duplicate index ${idx}`)
    seen.add(idx)
    if (i > 0) {
      assert.ok(idx > picks1[i - 1], `stratified indices must be strictly increasing at ${i}`)
    }
  }
  assert.ok(picks1[0] < 10 && picks1[picks1.length - 1] >= PARTICLE_BUDGET_GPU - 10, 'stratified indices span full range')

  // Field smaller than budget returns all indices [0..count-1]
  const smallField = {
    count: 1200,
    pos: new Float32Array(1200 * 4),
    col: new Float32Array(1200 * 4),
    delay: new Float32Array(1200),
    boundingRadius: 1,
  }
  const smallPicks = selectStratifiedIndices(smallField, sA1, PARTICLE_BUDGET_CPU)
  assert.equal(smallPicks.length, 1200)
  for (let i = 0; i < 1200; i++) assert.equal(smallPicks[i], i)

  // Zero count or zero budget returns empty Uint32Array
  assert.equal(selectStratifiedIndices({ ...smallField, count: 0 }, sA1, PARTICLE_BUDGET_CPU).length, 0)
  assert.equal(selectStratifiedIndices(gpuField, defaultSeeds, 0).length, 0)
})

test('sampleKnotField: real knots (AAA, 9_35, reduced 9_35), worldRadius scaling, and sRGB [0..1] range', () => {
  const seeds = createParticleSeeds(PARTICLE_BUDGET_GPU)
  const trefoil = makeGeometry('AAA')
  const k935 = makeGeometry('AABaBBCbbDcBDC')
  const b935 = parse('AABaBBCbbDcBDC')
  const red935 = buffers(
    build(
      surface(b935.n, reduceBands(b935.generators, b935.n, 1).bands.map((b) => ({ i: b.i, j: b.j, twist: b.sign }))),
      defaults,
    ),
  )

  for (const [label, geom] of [['AAA', trefoil], ['9_35', k935], ['9_35 reduced', red935]]) {
    const n = 2000
    const field = sampleKnotField(geom, initialLook, n, seeds)
    assert.equal(field.count, n)
    assert.equal(field.pos.length, n * 4)
    assert.equal(field.col.length, n * 4)
    assert.equal(field.delay.length, n)
    assertAllFinite(field.pos, `${label} pos`)
    assertAllFinite(field.col, `${label} col`)
    assertAllFinite(field.delay, `${label} delay`)

    let maxCoord = 0
    for (let i = 0; i < n; i++) {
      const o = i * 4
      maxCoord = Math.max(maxCoord, Math.abs(field.pos[o]), Math.abs(field.pos[o + 1]), Math.abs(field.pos[o + 2]))
      assert.ok(field.pos[o + 3] > 0, `${label}: worldRadius > 0`)
      for (let c = 0; c < 3; c++) {
        assert.ok(field.col[o + c] >= 0 && field.col[o + c] <= 1, `${label}: sRGB[${c}] in [0, 1]`)
      }
      assert.ok(field.col[o + 3] >= 0.12 && field.col[o + 3] <= 1, `${label}: glow in [0.12, 1]`)
      assert.ok(field.delay[i] >= 0 && field.delay[i] <= 1, `${label}: delay in [0, 1]`)
    }
    assert.ok(maxCoord > 0.1, `${label}: non-zero sampled positions`)
  }

  // Verify worldRadius scales proportionally with boundingRadius inside [0.8, 12]
  const smallR = makeGeometry('AAA')
  smallR.boundingRadius = 1.0
  const largeR = makeGeometry('AAA')
  largeR.boundingRadius = 4.0
  const fSmall = sampleKnotField(smallR, initialLook, 200, seeds)
  const fLarge = sampleKnotField(largeR, initialLook, 200, seeds)
  const ratio = fLarge.pos[3] / fSmall.pos[3]
  assert.ok(Math.abs(ratio - 4.0) < 1e-5, `expected worldRadius ratio 4.0, got ${ratio}`)
})

test('sampleKnotField: wire-only V1 fallback, all-off layers, extreme braids, and degenerate geometries', () => {
  const seeds = createParticleSeeds(4000)
  const trefoil = makeGeometry('AAA')

  // V1: look.surface=false, look.boundary=false, look.wire=true -> surface-sampled particles
  const wireLook = { ...initialLook, surface: false, boundary: false, wire: true }
  const wireField = sampleKnotField(trefoil, wireLook, 500, seeds)
  assert.equal(wireField.count, 500)
  assertAllFinite(wireField.pos, 'wire-only pos')
  assertAllFinite(wireField.col, 'wire-only col')
  assertAllFinite(wireField.delay, 'wire-only delay')

  const expectedScale = Math.min(12, Math.max(0.8, trefoil.boundingRadius))
  const expectedSurfRadius = 0.0044 * expectedScale
  let nonZeroCoords = 0
  let interiorHits = 0
  const vertTriples = new Set()
  for (let v = 0; v < trefoil.positions.length; v += 3) {
    vertTriples.add(
      `${trefoil.positions[v].toFixed(4)},${trefoil.positions[v + 1].toFixed(4)},${trefoil.positions[v + 2].toFixed(4)}`,
    )
  }
  for (let i = 0; i < 500; i++) {
    const o = i * 4
    assert.ok(Math.abs(wireField.pos[o + 3] - expectedSurfRadius) < 1e-6, 'wire-only uses surface worldRadius')
    if (Math.hypot(wireField.pos[o], wireField.pos[o + 1], wireField.pos[o + 2]) > 1e-3) nonZeroCoords++
    const key = `${wireField.pos[o].toFixed(4)},${wireField.pos[o + 1].toFixed(4)},${wireField.pos[o + 2].toFixed(4)}`
    if (!vertTriples.has(key)) interiorHits++
  }
  assert.ok(nonZeroCoords > 400, 'wire-only produces non-zero coordinates')
  assert.ok(interiorHits > 100, 'wire-only samples triangle interiors rather than only vertices')

  // All layers disabled (surface=false, boundary=false, wire=false)
  const noneLook = { ...initialLook, surface: false, boundary: false, wire: false }
  const noneField = sampleKnotField(trefoil, noneLook, 300, seeds)
  assert.equal(noneField.count, 300)
  assertAllFinite(noneField.pos, 'all-off pos')
  assertAllFinite(noneField.col, 'all-off col')
  assertAllFinite(noneField.delay, 'all-off delay')

  // Extreme braid inputs from SPEC §6.2
  for (const [word, opts] of [
    ['', defaults],
    ['4:', defaults],
    ['Aa', defaults],
    ['A'.repeat(1000), { ...defaults, resolution: 1 }],
  ]) {
    const g = makeGeometry(word, opts)
    const f = sampleKnotField(g, initialLook, 250, seeds)
    assertAllFinite(f.pos, `extreme("${word.slice(0, 8)}") pos`)
    assertAllFinite(f.col, `extreme("${word.slice(0, 8)}") col`)
    assertAllFinite(f.delay, `extreme("${word.slice(0, 8)}") delay`)
  }

  // Empty and degenerate geometries
  const degenerates = [
    ['empty positions', makeDegenerateGeometry()],
    [
      'zero-area triangles',
      makeDegenerateGeometry({
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]),
        faces: new Uint32Array([0, 1, 2]),
        loops: [],
        boundingRadius: 0,
      }),
    ],
    [
      'zero-length loops',
      makeDegenerateGeometry({
        positions: new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]),
        faces: new Uint32Array(0),
        loops: [new Uint32Array([0, 1, 2])],
        boundingRadius: 0,
      }),
    ],
    [
      'valid positions with boundingRadius=0',
      makeDegenerateGeometry({
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        faces: new Uint32Array([0, 1, 2]),
        loops: [new Uint32Array([0, 1, 2])],
        boundingRadius: 0,
      }),
    ],
  ]

  for (const [label, deg] of degenerates) {
    for (const look of [initialLook, wireLook, noneLook]) {
      const f = sampleKnotField(deg, look, 128, seeds)
      assert.equal(f.count, 128)
      assertAllFinite(f.pos, `${label} pos`)
      assertAllFinite(f.col, `${label} col`)
      assertAllFinite(f.delay, `${label} delay`)
    }
    const zeroCount = sampleKnotField(deg, initialLook, 0, seeds)
    assert.equal(zeroCount.count, 0)
    assert.equal(zeroCount.pos.length, 0)
  }
})

test('isLightGround & legibleColor: light (#f3f4f1) vs dark (#0e1318) contrast clamping', () => {
  assert.equal(isLightGround(LIGHT_GROUND), true)
  assert.equal(isLightGround(DARK_GROUND), false)

  const lightInk = [0.075, 0.125, 0.11]
  const darkInk = [0.925, 0.95, 0.94]

  // Near-white flat color snaps to dark ink on light ground, stays bright on dark ground
  const nearWhite = [0.95, 0.95, 0.95]
  assert.deepEqual(legibleColor(nearWhite, true, lightInk), lightInk)
  assert.deepEqual(legibleColor(nearWhite, false, darkInk), nearWhite)

  // Near-black flat color snaps to light ink on dark ground, stays dark on light ground
  const nearBlack = [0.05, 0.05, 0.05]
  assert.deepEqual(legibleColor(nearBlack, false, darkInk), darkInk)
  assert.deepEqual(legibleColor(nearBlack, true, lightInk), nearBlack)

  // Bright saturated color is darkened on light ground (luma <= 0.42), dark saturated color is lifted on dark ground (luma >= 0.30)
  const brightYellow = [0.98, 0.95, 0.2]
  const clampedOnLight = legibleColor(brightYellow, true, lightInk)
  assert.ok(luma(clampedOnLight) <= 0.42 + 1e-6, `light ground luma ${luma(clampedOnLight)} > 0.42`)

  const deepNavy = [0.03, 0.05, 0.25]
  const liftedOnDark = legibleColor(deepNavy, false, darkInk)
  assert.ok(luma(liftedOnDark) >= 0.30 - 1e-6, `dark ground luma ${luma(liftedOnDark)} < 0.30`)

  // sampleKnotField adapts colors cleanly across light vs dark grounds
  const seeds = createParticleSeeds(500)
  const trefoil = makeGeometry('AAA')
  const extremeLookLight = { ...initialLook, front: '#ffffff', back: '#f8f880', edge: '#eeeeee', ground: LIGHT_GROUND, colors: false }
  const extremeLookDark = { ...initialLook, front: '#000000', back: '#050825', edge: '#111111', ground: DARK_GROUND, colors: false }
  const fLight = sampleKnotField(trefoil, extremeLookLight, 200, seeds)
  const fDark = sampleKnotField(trefoil, extremeLookDark, 200, seeds)
  for (let i = 0; i < 200; i++) {
    const o = i * 4
    const ll = luma([fLight.col[o], fLight.col[o + 1], fLight.col[o + 2]])
    const ld = luma([fDark.col[o], fDark.col[o + 1], fDark.col[o + 2]])
    assert.ok(ll <= 0.45, `light ground particle[${i}] too bright: luma=${ll}`)
    assert.ok(ld >= 0.28, `dark ground particle[${i}] too dark: luma=${ld}`)
  }
})

test('evalParticleFlight: endpoint convergence, curl drift mid-flight boost, and dissolveScatter perturbation', () => {
  const seeds = createParticleSeeds(400)
  const gA = makeGeometry('AAA')
  const gB = makeGeometry('AbAb')
  const fA = sampleKnotField(gA, initialLook, 400, seeds)
  const fB = sampleKnotField(gB, { ...initialLook, front: '#b84b31', edge: '#26313f' }, 400, seeds)

  const profile = transitionProfileFor('knot-switch')
  const invScale = 1 / Math.max(0.5, fB.boundingRadius)
  const endT = profile.staggerSeconds + profile.flightSeconds * 1.18
  const out8 = new Float32Array(8)

  // 1. t = 0 (dissolveScatter = 0) matches fromPos / fromCol
  for (let i = 0; i < fA.count; i++) {
    evalParticleFlight(
      fA.pos,
      fA.col,
      fB.pos,
      fB.col,
      fB.delay,
      seeds,
      i,
      { t: 0, flightSeconds: profile.flightSeconds, staggerSeconds: profile.staggerSeconds, swirl: profile.swirl, invScale, dissolveScatter: 0 },
      out8,
    )
    const o = i * 4
    for (let k = 0; k < 4; k++) {
      assert.ok(Math.abs(out8[k] - fA.pos[o + k]) < 1e-6, `t=0 pos[${k}] mismatch at ${i}`)
      assert.ok(Math.abs(out8[4 + k] - fA.col[o + k]) < 1e-6, `t=0 col[${k}] mismatch at ${i}`)
    }
  }

  // 2. t >= staggerSeconds + flightSeconds * 1.18 converges to toPos / toCol within 1e-5
  for (const tDone of [endT, endT + 0.5]) {
    for (let i = 0; i < fA.count; i++) {
      evalParticleFlight(
        fA.pos,
        fA.col,
        fB.pos,
        fB.col,
        fB.delay,
        seeds,
        i,
        { t: tDone, flightSeconds: profile.flightSeconds, staggerSeconds: profile.staggerSeconds, swirl: profile.swirl, invScale, dissolveScatter: 0 },
        out8,
      )
      const o = i * 4
      for (let k = 0; k < 4; k++) {
        assert.ok(Math.abs(out8[k] - fB.pos[o + k]) < 1e-5, `t=${tDone} pos[${k}] mismatch at ${i}`)
        assert.ok(Math.abs(out8[4 + k] - fB.col[o + k]) < 1e-5, `t=${tDone} col[${k}] mismatch at ${i}`)
      }
    }
  }

  // 3. Mid-flight curl drift diverges smoothly from straight-line lerp and exhibits (1 + mid * 0.35) alpha boost
  const midParamsNoSwirl = {
    t: 0.5 * profile.flightSeconds + 0.25 * profile.staggerSeconds,
    flightSeconds: profile.flightSeconds,
    staggerSeconds: profile.staggerSeconds,
    swirl: 0,
    invScale,
  }
  const midParamsSwirl = { ...midParamsNoSwirl, swirl: profile.swirl }
  const outNoSwirl = new Float32Array(8)
  const outSwirl = new Float32Array(8)
  const outNext = new Float32Array(8)

  let diverged = 0
  let boosted = 0
  for (let i = 0; i < fA.count; i++) {
    evalParticleFlight(fA.pos, fA.col, fB.pos, fB.col, fB.delay, seeds, i, midParamsNoSwirl, outNoSwirl)
    evalParticleFlight(fA.pos, fA.col, fB.pos, fB.col, fB.delay, seeds, i, midParamsSwirl, outSwirl)
    evalParticleFlight(
      fA.pos,
      fA.col,
      fB.pos,
      fB.col,
      fB.delay,
      seeds,
      i,
      { ...midParamsSwirl, t: midParamsSwirl.t + 1e-3 },
      outNext,
    )
    assertAllFinite(outSwirl, `mid-flight outSwirl[${i}]`)

    const drift = Math.hypot(outSwirl[0] - outNoSwirl[0], outSwirl[1] - outNoSwirl[1], outSwirl[2] - outNoSwirl[2])
    const s2 = seeds[i * 4 + 2]
    const maxTheoreticalDrift = (Math.SQRT2 * 2 * profile.swirl * (0.55 + 0.9 * s2)) / invScale
    assert.ok(drift <= maxTheoreticalDrift + 1e-4, `curl drift ${drift} exceeded bound ${maxTheoreticalDrift}`)
    if (drift > 1e-4) diverged++

    const stepDelta = Math.hypot(outNext[0] - outSwirl[0], outNext[1] - outSwirl[1], outNext[2] - outSwirl[2])
    assert.ok(stepDelta < 0.05, `mid-flight trajectory jumped abruptly: stepDelta=${stepDelta}`)

    // Compute exact mid for this particle to check 1 + mid * 0.35 alpha boost
    const d = fB.delay[i]
    const denom = profile.flightSeconds * (0.82 + 0.36 * seeds[i * 4])
    const rawLife = Math.max(0, Math.min(1, (midParamsSwirl.t - d * profile.staggerSeconds) / denom))
    const life = 1 - Math.pow(1 - rawLife, 1.8)
    const e = life * life * life * (life * (life * 6 - 15) + 10)
    const mid = 4 * e * (1 - e)
    const baseAlpha = fA.col[i * 4 + 3] + (fB.col[i * 4 + 3] - fA.col[i * 4 + 3]) * e
    const expectedAlpha = baseAlpha * (1 + mid * 0.35)
    assert.ok(Math.abs(outSwirl[7] - expectedAlpha) < 1e-6, `alpha boost mismatch: ${outSwirl[7]} vs ${expectedAlpha}`)
    if (mid > 0.1) boosted++
  }
  assert.ok(diverged > fA.count * 0.5, 'majority of mid-flight particles exhibit curl drift')
  assert.ok(boosted > fA.count * 0.5, 'majority of mid-flight particles exhibit alpha boost')

  // 4. dissolveScatter > 0 gently perturbs positions at t = 0 without NaN
  let perturbed = 0
  for (let i = 0; i < fA.count; i++) {
    evalParticleFlight(
      fA.pos,
      fA.col,
      fB.pos,
      fB.col,
      fB.delay,
      seeds,
      i,
      { t: 0, flightSeconds: profile.flightSeconds, staggerSeconds: profile.staggerSeconds, swirl: profile.swirl, invScale, dissolveScatter: 0.75 },
      out8,
    )
    assertAllFinite(out8, `dissolveScatter[${i}]`)
    const o = i * 4
    const disp = Math.hypot(out8[0] - fA.pos[o], out8[1] - fA.pos[o + 1], out8[2] - fA.pos[o + 2])
    if (disp > 1e-5) perturbed++
    assert.ok(disp < 0.5 / invScale, `dissolveScatter perturbation too large: ${disp}`)
  }
  assert.ok(perturbed > fA.count * 0.8, 'dissolveScatter perturbs positions away from rest')
})

test('captureFlightSnapshot: mid-flight accuracy, alias-safety (target === from), and retarget convergence', () => {
  const count = 300
  const seeds = createParticleSeeds(count)
  const fA = sampleKnotField(makeGeometry('AAA'), initialLook, count, seeds)
  const fB = sampleKnotField(makeGeometry('AbAb'), { ...initialLook, front: '#b84b31' }, count, seeds)
  const fC = sampleKnotField(makeGeometry('AABaBBCbbDcBDC'), { ...initialLook, front: '#2d3f91', edge: '#c89135' }, count, seeds)

  const prof1 = transitionProfileFor('knot-switch')
  const midParams = {
    t: 0.5 * prof1.flightSeconds + 0.3 * prof1.staggerSeconds,
    flightSeconds: prof1.flightSeconds,
    staggerSeconds: prof1.staggerSeconds,
    swirl: prof1.swirl,
    invScale: 1 / Math.max(0.5, fB.boundingRadius),
  }

  const snapFresh = captureFlightSnapshot(fA, fB, seeds, midParams)
  assert.equal(snapFresh.count, count)
  assertAllFinite(snapFresh.pos, 'snapFresh.pos')
  assertAllFinite(snapFresh.col, 'snapFresh.col')

  const out8 = new Float32Array(8)
  for (let i = 0; i < count; i++) {
    evalParticleFlight(fA.pos, fA.col, fB.pos, fB.col, fB.delay, seeds, i, midParams, out8)
    const o = i * 4
    for (let k = 0; k < 4; k++) {
      assert.ok(Math.abs(snapFresh.pos[o + k] - out8[k]) < 1e-6, `snap pos[${k}] mismatch at ${i}`)
      assert.ok(Math.abs(snapFresh.col[o + k] - out8[4 + k]) < 1e-6, `snap col[${k}] mismatch at ${i}`)
    }
  }

  // Alias-safe when target === from
  const fAAlias = {
    count: fA.count,
    pos: new Float32Array(fA.pos),
    col: new Float32Array(fA.col),
    delay: new Float32Array(fA.delay),
    boundingRadius: fA.boundingRadius,
  }
  const returned = captureFlightSnapshot(fAAlias, fB, seeds, midParams, fAAlias)
  assert.equal(returned, fAAlias, 'reuses target object when target === from')
  assert.deepEqual(fAAlias.pos, snapFresh.pos, 'alias-safe snapshot pos matches fresh capture')
  assert.deepEqual(fAAlias.col, snapFresh.col, 'alias-safe snapshot col matches fresh capture')
  assert.deepEqual(fAAlias.delay, snapFresh.delay, 'alias-safe snapshot delay matches fresh capture')

  // Retargeting from captured snapshot to third field fC
  const prof2 = transitionProfileFor('braid-edit')
  const invScaleC = 1 / Math.max(0.5, fC.boundingRadius)
  const endT2 = prof2.staggerSeconds + prof2.flightSeconds * 1.18

  // At t = 0 of new flight, particles start exactly at snapFresh
  for (let i = 0; i < count; i++) {
    evalParticleFlight(
      snapFresh.pos,
      snapFresh.col,
      fC.pos,
      fC.col,
      fC.delay,
      seeds,
      i,
      { t: 0, flightSeconds: prof2.flightSeconds, staggerSeconds: prof2.staggerSeconds, swirl: prof2.swirl, invScale: invScaleC, dissolveScatter: 0 },
      out8,
    )
    const o = i * 4
    for (let k = 0; k < 4; k++) {
      assert.ok(Math.abs(out8[k] - snapFresh.pos[o + k]) < 1e-6)
      assert.ok(Math.abs(out8[4 + k] - snapFresh.col[o + k]) < 1e-6)
    }
  }

  // At flight end, particles converge cleanly to fC
  for (let i = 0; i < count; i++) {
    evalParticleFlight(
      snapFresh.pos,
      snapFresh.col,
      fC.pos,
      fC.col,
      fC.delay,
      seeds,
      i,
      { t: endT2, flightSeconds: prof2.flightSeconds, staggerSeconds: prof2.staggerSeconds, swirl: prof2.swirl, invScale: invScaleC, dissolveScatter: 0 },
      out8,
    )
    const o = i * 4
    for (let k = 0; k < 4; k++) {
      assert.ok(Math.abs(out8[k] - fC.pos[o + k]) < 1e-5, `retargeted end pos[${k}] mismatch at ${i}`)
      assert.ok(Math.abs(out8[4 + k] - fC.col[o + k]) < 1e-5, `retargeted end col[${k}] mismatch at ${i}`)
    }
  }
})

test('transition speed helpers: clamping, log2 monotonicity, profile scaling, schedule invariants, and preview permutation', () => {
  assert.equal(TRANSITION_SPEED_MIN, 0.25)
  assert.equal(TRANSITION_SPEED_MAX, 4)

  // sanitizeTransitionSpeed & sanitizeTransitionTiming
  assert.equal(sanitizeTransitionSpeed(NaN), 1)
  assert.equal(sanitizeTransitionSpeed(Infinity, 1.5), 1.5)
  assert.equal(sanitizeTransitionSpeed('2'), 1)
  assert.equal(sanitizeTransitionSpeed(0.01), 0.25)
  assert.equal(sanitizeTransitionSpeed(99), 4)
  assert.equal(sanitizeTransitionSpeed(1.5), 1.5)

  assert.deepEqual(sanitizeTransitionTiming(), DEFAULT_TRANSITION_TIMING)
  assert.deepEqual(
    sanitizeTransitionTiming({ enabled: false, dissolveSpeed: 0.1, flightSpeed: 10, settleSpeed: NaN }),
    { enabled: false, dissolveSpeed: 0.25, flightSpeed: 4, settleSpeed: 1 },
  )

  // Exact landmarks and strict monotonicity across [-2, 2] step 0.1
  assert.equal(speedFromExponent(-2), 0.25)
  assert.equal(speedFromExponent(-1), 0.5)
  assert.equal(speedFromExponent(0), 1)
  assert.equal(speedFromExponent(1), 2)
  assert.equal(speedFromExponent(2), 4)
  assert.equal(speedFromExponent(-99), 0.25)
  assert.equal(speedFromExponent(99), 4)
  assert.equal(speedFromExponent(NaN), 1)
  assert.ok(Math.abs(exponentFromSpeed(0.25) + 2) < 1e-9)
  assert.ok(Math.abs(exponentFromSpeed(1)) < 1e-9)
  assert.ok(Math.abs(exponentFromSpeed(4) - 2) < 1e-9)

  let prev = 0
  for (let i = -20; i <= 20; i++) {
    const val = speedFromExponent(i / 10)
    assert.ok(val > prev, `speedFromExponent(${i / 10}) = ${val} must exceed ${prev}`)
    prev = val
  }

  // transitionProfileFor with custom speeds and enabled=false
  const base = transitionProfileFor('knot-switch')
  const custom = transitionProfileFor('knot-switch', {
    enabled: true,
    dissolveSpeed: 0.5,
    flightSpeed: 2,
    settleSpeed: 4,
  })
  assert.ok(Math.abs(custom.dissolveSeconds - base.dissolveSeconds * 2) < 1e-9)
  assert.ok(Math.abs(custom.meshFadeOutSeconds - base.meshFadeOutSeconds * 2) < 1e-9)
  assert.ok(Math.abs(custom.flightSeconds - base.flightSeconds / 2) < 1e-9)
  assert.ok(Math.abs(custom.staggerSeconds - base.staggerSeconds / 2) < 1e-9)
  assert.ok(Math.abs(custom.settleSeconds - base.settleSeconds / 4) < 1e-9)
  assert.equal(custom.swirl, base.swirl)

  assert.deepEqual(
    transitionProfileFor('knot-switch', { enabled: false }),
    transitionProfileFor('none'),
  )

  // computeTransitionSchedule invariants across extreme speed combinations
  const combos = [
    { enabled: true, dissolveSpeed: 0.25, flightSpeed: 4, settleSpeed: 4 },
    { enabled: true, dissolveSpeed: 4, flightSpeed: 4, settleSpeed: 0.25 },
    { enabled: true, dissolveSpeed: 0.25, flightSpeed: 0.25, settleSpeed: 0.25 },
    { enabled: true, dissolveSpeed: 4, flightSpeed: 0.25, settleSpeed: 4 },
    { enabled: true, dissolveSpeed: 1, flightSpeed: 1, settleSpeed: 1 },
  ]
  for (const timing of combos) {
    const prof = transitionProfileFor('knot-switch', timing)
    for (const alpha of [0, 0.5, 1]) {
      const sch = computeTransitionSchedule(prof, alpha)
      for (const [k, v] of Object.entries(sch)) {
        assert.ok(Number.isFinite(v) && v >= 0, `${k} must be finite >= 0, got ${v}`)
      }
      assert.ok(sch.settleStart >= sch.dissolveTail - 1e-9, 'settleStart >= dissolveTail')
      assert.ok(sch.totalMorphToIdle > 0, 'totalMorphToIdle > 0')
      const overlap = sch.flightDelay + sch.flightSpan - sch.settleStart
      assert.ok(overlap <= 0.16 + 1e-9, `settleOverlap ${overlap} exceeded 0.16s`)
      if (alpha === 0) {
        assert.equal(sch.dissolveTail, 0)
        assert.equal(sch.flightDelay, 0)
      }
    }
  }

  // permuteParticleField preserves multiset while producing non-zero displacement
  const seeds = createParticleSeeds(200)
  const src = sampleKnotField(makeGeometry('AAA'), initialLook, 200, seeds)
  const perm = permuteParticleField(src)
  assert.equal(perm.count, src.count)
  assert.equal(perm.boundingRadius, src.boundingRadius)
  let moved = 0
  for (let i = 0; i < src.count; i++) {
    const o = i * 4
    if (Math.hypot(perm.pos[o] - src.pos[o], perm.pos[o + 1] - src.pos[o + 1], perm.pos[o + 2] - src.pos[o + 2]) > 1e-4) {
      moved++
    }
  }
  assert.ok(moved > src.count * 0.9, `expected >90% particles displaced by permutation, got ${moved}/${src.count}`)
  const sortKeys = (f) =>
    Array.from({ length: f.count }, (_, i) => `${f.pos[i * 4].toFixed(5)},${f.pos[i * 4 + 1].toFixed(5)},${f.pos[i * 4 + 2].toFixed(5)},${f.col[i * 4].toFixed(5)}`).sort()
  assert.deepEqual(sortKeys(perm), sortKeys(src))
})

test('evalParticleVisibility: exact endpoints, spatial delay ordering, and monotonicity', () => {
  for (const fd of [0, 0.25, 0.5, 1]) {
    for (const td of [0, 0.25, 0.5, 1]) {
      assert.equal(evalParticleVisibility(fd, td, 0, 0), 0, `dissolve=0 -> 0 for fd=${fd}, td=${td}`)
      assert.ok(Math.abs(evalParticleVisibility(fd, td, 1, 0) - 1) < 1e-9, `dissolve=1,settle=0 -> 1 for fd=${fd}, td=${td}`)
      assert.ok(Math.abs(evalParticleVisibility(fd, td, 1, 1)) < 1e-9, `settle=1 -> 0 for fd=${fd}, td=${td}`)
    }
  }

  // Spatial ordering: inner/low-delay particles crystallize before outer/high-delay particles
  const midDissolve = 0.45
  assert.ok(
    evalParticleVisibility(0, 0, midDissolve, 0) > evalParticleVisibility(1, 0, midDissolve, 0),
    'fromDelay=0 appears before fromDelay=1 during dissolve',
  )
  assert.equal(evalParticleVisibility(1, 0, midDissolve, 0), 0, 'fromDelay=1 waits until dissolve > 0.52')

  // Solidify ordering: low-delay target particles vanish before high-delay target particles
  const midSettle = 0.5
  assert.ok(
    evalParticleVisibility(0, 0, 1, midSettle) < evalParticleVisibility(0, 1, 1, midSettle),
    'toDelay=0 solidifies/vanishes before toDelay=1 during settle',
  )

  // Monotonic non-decreasing in dissolve [0..1] and non-increasing in settle [0..1]
  for (const dVal of [0, 0.5, 1]) {
    let prev = -1
    for (let i = 0; i <= 50; i++) {
      const v = evalParticleVisibility(dVal, 0, i / 50, 0)
      assert.ok(v >= prev - 1e-12 && v >= 0 && v <= 1, `non-monotonic dissolve at ${i / 50}: ${v} < ${prev}`)
      prev = v
    }
    prev = 2
    for (let i = 0; i <= 50; i++) {
      const v = evalParticleVisibility(0, dVal, 1, i / 50)
      assert.ok(v <= prev + 1e-12 && v >= 0 && v <= 1, `non-monotonic settle at ${i / 50}: ${v} > ${prev}`)
      prev = v
    }
  }
})

test('sampleDiffKnotField: concentrates particles on active triangles and falls back to sampleKnotField when inactive', () => {
  const seeds = createParticleSeeds(PARTICLE_BUDGET_GPU)
  const surfPrev = parse('AAAA')
  const surfNext = parse('aAAA')
  const gPrev = buffers(build(surfPrev, defaults))
  const gNext = buffers(build(surfNext, defaults))

  const diff = computeBraidEditDiff(gPrev.surfaceInfo, gNext.surfaceInfo, false)
  assert.equal(diff.mode, 'local-diff')
  const weights = computeDiffVertexWeights(gNext, diff.changedBands, diff.totalBands)

  const diffField = sampleDiffKnotField(gNext, initialLook, 1200, seeds, weights.surfaceWeights)
  assert.equal(diffField.count, 1200)
  assertAllFinite(diffField.pos, 'sampleDiffKnotField pos')
  assertAllFinite(diffField.col, 'sampleDiffKnotField col')
  assertAllFinite(diffField.delay, 'sampleDiffKnotField delay')

  // Every sampled particle must lie close to at least one active vertex (w > 0.05)
  const activeVerts = []
  for (let v = 0; v < weights.surfaceWeights.length; v++) {
    if (weights.surfaceWeights[v] > 0.05) activeVerts.push(v)
  }
  assert.ok(activeVerts.length > 0, 'must have active diff vertices')

  let maxMinDist = 0
  for (let i = 0; i < diffField.count; i++) {
    const px = diffField.pos[i * 4]
    const py = diffField.pos[i * 4 + 1]
    const pz = diffField.pos[i * 4 + 2]
    let minD = Infinity
    for (const v of activeVerts) {
      const v3 = v * 3
      const d = Math.hypot(
        px - gNext.positions[v3],
        py - gNext.positions[v3 + 1],
        pz - gNext.positions[v3 + 2],
      )
      if (d < minD) minD = d
    }
    if (minD > maxMinDist) maxMinDist = minD
  }
  assert.ok(maxMinDist < 0.85, `diff particles should stay localized to active crossing, maxMinDist=${maxMinDist}`)

  // Zero/below-threshold weights fall back cleanly to uniform sampleKnotField
  const uniform = sampleKnotField(gNext, initialLook, 500, seeds)
  const zeroFallback = sampleDiffKnotField(gNext, initialLook, 500, seeds, new Float32Array(weights.surfaceWeights.length))
  const lowWeight = new Float32Array(weights.surfaceWeights.length).fill(0.04)
  const lowFallback = sampleDiffKnotField(gNext, initialLook, 500, seeds, lowWeight)
  assert.deepEqual(zeroFallback, uniform)
  assert.deepEqual(lowFallback, uniform)
})
