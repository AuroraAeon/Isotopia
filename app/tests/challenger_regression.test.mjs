import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'
import { parse } from '../src/math/braid.ts'
import { build, defaults } from '../src/mesh/model.ts'
import { buffers } from '../src/mesh/buffers.ts'
import { buildLayoutMorph } from '../src/mesh/morph.ts'

let server
let engineMod

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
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

function makeMockViewerEnv() {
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
          matches: false,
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

test('Desktop CSP compatibility: app/index.html scripts must be allowed by desktop/src/assets.rs script-src policy', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  const assetsRs = readFileSync(new URL('../../desktop/src/assets.rs', import.meta.url), 'utf8')

  const cspMatch = assetsRs.match(/script-src\s+([^;"]+)/)
  assert.ok(cspMatch, 'desktop/src/assets.rs must declare a script-src CSP directive')
  const scriptSrc = cspMatch[1]
  const allowsUnsafeInline = scriptSrc.includes("'unsafe-inline'")

  const inlineScripts = []
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1]
    const body = m[2]
    if (/\bsrc\s*=/.test(attrs)) continue
    inlineScripts.push(body)
  }

  if (!allowsUnsafeInline) {
    for (const body of inlineScripts) {
      const sha256 = `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`
      assert.ok(
        scriptSrc.includes(sha256),
        `Inline <script> in app/index.html is blocked by desktop/src/assets.rs CSP (script-src ${scriptSrc}); move boot script to external src or authorize ${sha256}`,
      )
    }
  }
})

test('Viewer.setModel with braid-edit during active layout-morph finalizes morph pose before local-diff dissolve', async () => {
  const { makeEl, globals } = makeMockViewerEnv()
  await withMockGlobals(globals, () => {
    const host = makeEl('div')
    const viewer = new engineMod.Viewer(host, () => {}, () => {})

    const s1 = parse('AAAA')
    const s2 = parse('aAAA')
    const g1 = buffers(build(s1, defaults))
    const g2Fan = buffers(build(s2, { ...defaults, layout: 'Fan' }))
    const morphFan = buildLayoutMorph(s1, defaults, { ...defaults, layout: 'Fan' })
    const endFanX0 = morphFan.keyframes[morphFan.keyframes.length - 1].positions[0]

    viewer.setModel(g1, true, 'none')
    viewer.setMorph(morphFan, false)
    // Advance slightly into Classic -> Fan morph (still near Classic start pose)
    viewer.advanceTransition(0.05)

    // Interrupt with a local-diff braid-edit in the target Fan layout
    viewer.setModel(g2Fan, false, 'braid-edit')
    assert.equal(host.dataset.transitionReason, 'braid-edit')
    assert.equal(host.dataset.transitionMode, 'local-diff')

    // The dissolving base mesh must already be finalized to Fan (morph end), not frozen at t~0.05 Classic
    const activeX0 = viewer.model.positions[0]
    assert.ok(
      Math.abs(activeX0 - endFanX0) < 1e-4,
      `Expected base mesh during local-diff to match finalized Fan pose (${endFanX0}), got mid-morph Classic pose (${activeX0})`,
    )

    viewer.dispose()
  })
})
