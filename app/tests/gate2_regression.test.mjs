import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'
import { parse } from '../src/math/braid.ts'
import { build, defaults } from '../src/mesh/model.ts'
import { buffers } from '../src/mesh/buffers.ts'
import { buildLayoutMorph } from '../src/mesh/morph.ts'
import { computeBraidEditDiff, computeDiffVertexWeights } from '../src/math/braidDiff.ts'
import { handleQuery } from '../src/worker.ts'
import { software } from '../src/view/software.ts'
import { initialLook } from '../src/view/style.ts'
import { PerspectiveCamera } from 'three'

let server
let knotInfo
let engineMod

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  knotInfo = await server.ssrLoadModule('/src/ui/knotInfo.ts')
  engineMod = await server.ssrLoadModule('/src/view/engine.ts')
})

after(async () => {
  await server?.close()
})

async function withMockGlobals(overrides, fn) {
  const descriptors = new Map()
  for (const [key, value] of Object.entries(overrides)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    })
  }
  try {
    return await fn()
  } finally {
    for (const [key, desc] of descriptors) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
  }
}

test('parseKnotInfoHtml handles out-of-range numeric entities, &sup2; entities, and nested table cells without crashing or truncating', () => {
  const outOfRangeHtml = `<!DOCTYPE html><html><body><table>
    <tr class="result"><td>name:</td><td>3_1</td></tr>
    <tr class="result"><td>crossing_number:</td><td>3</td></tr>
    <tr class="result"><td>signature:</td><td>&#9999999;&#x110000;&#x2212;2</td></tr>
  </table></body></html>`

  const parsedOob = knotInfo.parseKnotInfoHtml(outOfRangeHtml, '3_1', 1000)
  assert.ok(parsedOob, 'out-of-range numeric HTML entity must not crash parseKnotInfoHtml')
  assert.equal(parsedOob.signature, '−2')

  const entityHtml = `<!DOCTYPE html><html><body><table>
    <tr class="result"><td>name:</td><td>3_1</td></tr>
    <tr class="result"><td>crossing_number:</td><td>3</td></tr>
    <tr class="result"><td>alexander_polynomial:</td><td>t&sup2; &minus; t + 1</td></tr>
  </table></body></html>`

  const parsedEntity = knotInfo.parseKnotInfoHtml(entityHtml, '3_1', 1000)
  assert.ok(parsedEntity)
  assert.equal(parsedEntity.alexanderPolynomial, 't² − t + 1')

  const nestedCellHtml = `<!DOCTYPE html><html><body><table>
    <tr class="result"><td>name:</td><td>3_1</td></tr>
    <tr class="result"><td>alexander_polynomial:</td><td><table><tr><td>t^-1</td><td>- 1</td></tr><tr><td>+ t</td><td></td></tr></table></td></tr>
    <tr class="result"><td>crossing_number:</td><td>3</td></tr>
    <tr class="result"><td>signature:</td><td>&minus;2</td></tr>
  </table></body></html>`

  const parsedNested = knotInfo.parseKnotInfoHtml(nestedCellHtml, '3_1', 1000)
  assert.ok(parsedNested)
  assert.equal(parsedNested.alexanderPolynomial, 't^-1 - 1 + t')
})

test('saveCachedKnotInfo does not wipe cache or report persisted:true when single-entry write hits QuotaExceededError', async () => {
  const map = new Map()
  const quotaOnNonEmptyCache = {
    get length() { return map.size },
    clear() { map.clear() },
    key(i) { return [...map.keys()][i] ?? null },
    getItem(k) { return map.has(k) ? map.get(k) : null },
    setItem(k, v) {
      const s = String(v)
      if (s.includes('"record"')) {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      map.set(k, s)
    },
    removeItem(k) { map.delete(k) },
  }

  await withMockGlobals({ localStorage: quotaOnNonEmptyCache }, () => {
    const rec = knotInfo.getOfflineKnotInfo('3_1')
    assert.ok(rec)
    const res = knotInfo.saveCachedKnotInfo({ ...rec, source: 'live', fetchedAt: 1000 }, 1000)
    assert.equal(res.persisted, false, 'single-entry QuotaExceededError must report persisted: false')
    assert.equal(
      map.get(knotInfo.KNOTINFO_CACHE_KEY),
      undefined,
      'single-entry QuotaExceededError must not write empty entries:[] to cache',
    )
  })
})

test('Viewer.orbitBy stays finite under extreme drag deltas and normalizes non-positive refSizePx', async () => {
  const makeEl = tag => ({
    tagName: tag.toUpperCase(),
    children: [],
    dataset: {},
    clientWidth: 800,
    clientHeight: 600,
    addEventListener() {},
    removeEventListener() {},
    replaceChildren(...n) { this.children = n },
    focus() {},
    setPointerCapture() {},
    getContext(type) {
      if (type !== '2d') return null
      return {
        canvas: this,
        clearRect() {},
        fillRect() {},
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        arc() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        setLineDash() {},
        drawImage() {},
      }
    },
  })

  await withMockGlobals(
    {
      document: { hidden: false, createElement: makeEl, addEventListener() {}, removeEventListener() {} },
      window: {
        setTimeout,
        clearTimeout,
        matchMedia: q => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }),
      },
      ResizeObserver: class { observe() {} disconnect() {} },
      IntersectionObserver: class { observe() {} disconnect() {} },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
      devicePixelRatio: 1,
    },
    () => {
      const host = makeEl('div')
      const viewer = new engineMod.Viewer(host, () => {}, () => {})
      const model = buffers(build(parse('AAA'), defaults))
      viewer.setModel(model, true, 'none')

      viewer.orbitBy(1e308, 1e308, 96)
      const q = viewer.getCameraQuaternion()
      assert.ok(q.every(Number.isFinite), `camera quaternion must remain finite, got ${JSON.stringify(q)}`)
      const norm = Math.hypot(q[0], q[1], q[2], q[3])
      assert.ok(Math.abs(norm - 1) < 1e-5, `camera quaternion must stay unit length, got ${norm}`)

      viewer.dispose()
    },
  )
})

function makeMockViewerEnv(reducedMotion = false) {
  const makeEl = tag => ({
    tagName: tag.toUpperCase(),
    children: [],
    dataset: {},
    clientWidth: 640,
    clientHeight: 480,
    addEventListener() {},
    removeEventListener() {},
    replaceChildren(...n) { this.children = n },
    focus() {},
    setPointerCapture() {},
    getContext(type) {
      if (type !== '2d') return null
      return {
        canvas: this,
        clearRect() {},
        fillRect() {},
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        arc() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        setLineDash() {},
        drawImage() {},
      }
    },
  })
  return {
    makeEl,
    globals: {
      document: { hidden: false, createElement: makeEl, addEventListener() {}, removeEventListener() {} },
      window: {
        setTimeout,
        clearTimeout,
        matchMedia: q => ({
          matches: reducedMotion && q.includes('prefers-reduced-motion'),
          media: q,
          addEventListener() {},
          removeEventListener() {},
        }),
      },
      ResizeObserver: class { observe() {} disconnect() {} },
      IntersectionObserver: class { observe() {} disconnect() {} },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
      devicePixelRatio: 1,
    },
  }
}

test('Viewer TransitionMode: local-diff braid-edit keeps transitionMode=local-diff, software diffOpts renders cleanly, and cancelTransition resets', async () => {
  const { makeEl, globals } = makeMockViewerEnv(false)
  await withMockGlobals(globals, () => {
    const host = makeEl('div')
    const viewer = new engineMod.Viewer(host, () => {}, () => {})
    const gPrev = buffers(build(parse('AAAA'), defaults))
    const gNext = buffers(build(parse('aAAA'), defaults))

    viewer.setModel(gPrev, true, 'none')
    assert.equal(host.dataset.transitionState, 'idle')
    assert.equal(host.dataset.transitionMode, 'global')

    viewer.setModel(gNext, false, 'braid-edit')
    assert.equal(host.dataset.transitionState, 'morphing')
    assert.equal(host.dataset.transitionReason, 'braid-edit')
    assert.equal(host.dataset.transitionMode, 'local-diff')
    assert.equal(viewer.getTransitionState().mode, 'local-diff')
    assert.ok(viewer.renderSync())

    // Insertion (AAAA -> AAAAA) must cleanly fall back to global mode
    const gInsert = buffers(build(parse('AAAAA'), defaults))
    viewer.setModel(gInsert, true, 'braid-edit')
    assert.equal(host.dataset.transitionMode, 'global')
    assert.equal(viewer.getTransitionState().mode, 'global')

    viewer.cancelTransition()
    assert.equal(host.dataset.transitionState, 'idle')
    assert.equal(host.dataset.transitionReason, 'none')
    assert.equal(host.dataset.transitionMode, 'global')

    // Software fallback handles diffOpts cleanly without throwing
    const canvas = makeEl('canvas')
    canvas.width = 160
    canvas.height = 120
    const ctx = canvas.getContext('2d')
    const cam = new PerspectiveCamera(35, 160 / 120, 0.1, 100)
    cam.position.set(0, -6, 3)
    cam.lookAt(0, 0, 0)
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    const diff = computeBraidEditDiff(gPrev.surfaceInfo, gNext.surfaceInfo, false)
    const weights = computeDiffVertexWeights(gPrev, diff.changedBands, diff.totalBands)
    let putCount = 0
    ctx.putImageData = img => {
      putCount++
      assert.equal(img.width, 160)
      assert.equal(img.height, 120)
    }
    software(ctx, gPrev, cam, initialLook, -1, 1, {
      diffFade: 0,
      diffWeights: weights.surfaceWeights,
      tubeDiffWeights: weights.tubeWeights,
    })
    assert.equal(putCount, 1)

    viewer.dispose()
  })
})

test('Viewer TransitionMode: layout-morph, mid-morph interruption, and reduced-motion safety', async () => {
  const s = parse('AAA')
  const morph1 = buildLayoutMorph(s, defaults, { ...defaults, layout: 'Fan' })

  // 1. Active motion: enters morphing / layout-morph, exposes MorphPose, handles mid-morph interruption
  const envMotion = makeMockViewerEnv(false)
  await withMockGlobals(envMotion.globals, () => {
    const host = envMotion.makeEl('div')
    const viewer = new engineMod.Viewer(host, () => {}, () => {})
    viewer.setModel(buffers(build(s, defaults)), true, 'none')

    viewer.setMorph(morph1, true)
    assert.equal(host.dataset.transitionState, 'morphing')
    assert.equal(host.dataset.transitionReason, 'layout-morph')
    assert.equal(host.dataset.transitionMode, 'layout-morph')
    const pose = viewer.getCurrentMorphPose()
    assert.ok(pose && pose.params && pose.shape, 'getCurrentMorphPose returns active MorphPose during morph')
    assert.ok(viewer.renderSync())

    // Interrupt mid-morph toward Petals using extracted MorphPose
    const morph2 = buildLayoutMorph(s, pose, { ...defaults, layout: 'Petals' })
    viewer.setMorph(morph2, true)
    assert.equal(host.dataset.transitionState, 'morphing')
    assert.equal(host.dataset.transitionMode, 'layout-morph')
    assert.ok(viewer.renderSync())

    viewer.cancelTransition()
    assert.equal(host.dataset.transitionState, 'idle')
    assert.equal(host.dataset.transitionReason, 'none')
    assert.equal(host.dataset.transitionMode, 'global')
    assert.equal(viewer.getCurrentMorphPose(), undefined)

    viewer.dispose()
  })

  // 2. Reduced-motion safety: setMorph resolves instantaneously to idle/global without deadlock
  const envReduced = makeMockViewerEnv(true)
  await withMockGlobals(envReduced.globals, () => {
    const host = envReduced.makeEl('div')
    const viewer = new engineMod.Viewer(host, () => {}, () => {})
    viewer.setModel(buffers(build(s, defaults)), true, 'none')

    viewer.setMorph(morph1, true)
    assert.equal(host.dataset.transitionState, 'idle')
    assert.equal(host.dataset.transitionReason, 'none')
    assert.equal(host.dataset.transitionMode, 'global')
    assert.equal(viewer.getCurrentMorphPose(), undefined)

    viewer.dispose()
  })
})

test('worker handleQuery: deduplicates ArrayBuffer transfers on morph and computes local-diff on braid-edit', () => {
  const morphOut = handleQuery({
    id: 1,
    word: 'AAA',
    kind: 'shape',
    shape: { ...defaults, layout: 'Fan', refine: 1 },
    reduced: false,
    fromShape: defaults,
  })
  assert.ok(morphOut.result && 'morph' in morphOut.result && morphOut.result.morph)
  assert.ok(morphOut.result.g)
  const uniqueTransfers = new Set(morphOut.transfer)
  assert.equal(uniqueTransfers.size, morphOut.transfer.length, 'transfer list must have zero duplicate ArrayBuffers')
  for (const buf of morphOut.transfer) {
    assert.ok(buf instanceof ArrayBuffer && buf.byteLength > 0, 'each transferred buffer must be non-empty ArrayBuffer')
  }
  // Structured clone with transfer list must succeed with zero DataCloneError
  const cloned = structuredClone(morphOut.result, { transfer: morphOut.transfer })
  assert.ok(cloned.g.positions.length > 0)
  assert.ok(cloned.morph.keyframes.length === 9)

  // Braid-edit diff computation in worker
  const prevOut = handleQuery({
    id: 2,
    word: 'AAAA',
    kind: 'shape',
    shape: defaults,
    reduced: false,
  })
  const editOut = handleQuery({
    id: 3,
    word: 'aAAA',
    kind: 'shape',
    shape: defaults,
    reduced: false,
    prevSurface: prevOut.result.g.surfaceInfo,
    prevReduced: false,
  })
  assert.ok(editOut.result && 'diff' in editOut.result)
  assert.equal(editOut.result.diff.mode, 'local-diff')
  assert.equal(new Set(editOut.transfer).size, editOut.transfer.length)
})
