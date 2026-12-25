import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PerspectiveCamera, Vector3 } from 'three'
import { parse, surface } from '../src/math/braid.ts'
import { invariants } from '../src/math/invariants.ts'
import { reduceBands } from '../src/math/reduce.ts'
import { build, defaults } from '../src/mesh/model.ts'
import { relax, refine } from '../src/mesh/smooth.ts'
import { buffers } from '../src/mesh/buffers.ts'
import { software } from '../src/view/software.ts'
import { initialLook } from '../src/view/style.ts'

const { knots } = JSON.parse(readFileSync(new URL('../src/catalog.json', import.meta.url), 'utf8'))

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[Math.max(0, idx)]
}

function bench(name, warmup, runs, ceilingMs, fn) {
  for (let i = 0; i < warmup; i++) fn()
  const samples = []
  let sink
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now()
    sink = fn()
    samples.push(performance.now() - t0)
  }
  samples.sort((a, b) => a - b)
  const median = percentile(samples, 50)
  const p95 = percentile(samples, 95)
  console.log(
    `${name.padEnd(36)} median=${median.toFixed(2).padStart(7)} ms  p95=${p95.toFixed(2).padStart(7)} ms  ceiling=${String(ceilingMs).padStart(5)} ms`,
  )
  assert.ok(median <= ceilingMs, `${name}: median ${median.toFixed(2)} ms exceeded ceiling ${ceilingMs} ms`)
  return { median, p95, sink }
}

const word4096 = 'Ab'.repeat(2048)
const k9 = knots.find((k) => k.id === '9_35')
const k10 = knots.find((k) => k.id === '10_165')
const b9 = parse(k9.word)
const b10 = parse(k10.word)
const parsedCatalog = knots.map((k) => ({ ...k, parsed: parse(k.word) }))

const r9 = reduceBands(b9.generators, b9.n, k9.genus)
const surf9Red = surface(b9.n, r9.bands.map((b) => ({ i: b.i, j: b.j, twist: b.sign })))

const cam = new PerspectiveCamera(35, 800 / 600, 0.1, 100)
cam.position.set(4, -7, 3.6)
cam.up.set(0, 0, 1)
cam.lookAt(new Vector3(0, 0, 0))
cam.updateProjectionMatrix()
cam.updateMatrixWorld()

const img800 = { width: 800, height: 600, data: new Uint8ClampedArray(800 * 600 * 4) }
const ctx800 = {
  canvas: { width: 800, height: 600 },
  createImageData: () => img800,
  putImageData: () => {},
}
const geom9 = buffers(build(surf9Red, { ...defaults, resolution: 2, smooth: 2, refine: 1 }))

console.log('Isotopia Performance Benchmarks (warm runs)')
console.log('-'.repeat(84))

bench('parse (4,096 crossings)', 3, 15, 25, () => parse(word4096))

bench('invariants (9_35 + 10_165)', 3, 15, 25, () => [
  invariants(b9.generators, b9.n),
  invariants(b10.generators, b10.n),
])

bench('reduceBands (9_35)', 3, 15, 25, () => reduceBands(b9.generators, b9.n, k9.genus))

bench('reduceBands (249-knot batch)', 1, 5, 350, () => {
  let count = 0
  for (const k of parsedCatalog) {
    count += reduceBands(k.parsed.generators, k.parsed.n, k.genus).bands.length
  }
  return count
})

bench('build + relax + refine + buffers', 2, 11, 50, () => {
  const m = build(surf9Red, { ...defaults, resolution: 2 })
  relax(m, 2, 1, m.radius)
  const ref = refine(m)
  return buffers({ ...m, ...ref })
})

bench('build + relax(4) + refine(2) + buf', 2, 7, 300, () => {
  const m = build(surf9Red, { ...defaults, resolution: 2 })
  relax(m, 4, 1, m.radius)
  const r1 = refine(m)
  const r2 = refine(r1)
  return buffers({ ...m, ...r2 })
})

bench('software rasterizer (800x600)', 2, 11, 50, () => {
  software(ctx800, geom9, cam, initialLook, -1)
})

console.log('-'.repeat(84))
console.log('All benchmark ceilings passed.')
