import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as THREE from 'three'
import { createServer } from 'vite'
import { parse } from '../src/math/braid.ts'
import { build, defaults } from '../src/mesh/model.ts'
import { buffers } from '../src/mesh/buffers.ts'

let server
let gizmoMod
let engineMod
let styleMod

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  gizmoMod = await server.ssrLoadModule('/src/ui/OrientationGizmo.tsx')
  engineMod = await server.ssrLoadModule('/src/view/engine.ts')
  styleMod = await server.ssrLoadModule('/src/view/style.ts')
})

after(async () => {
  await server?.close()
})

function assertQuatEquiv(actual, expected, eps = 1e-6, label = 'quaternion') {
  const dot =
    actual[0] * expected[0] +
    actual[1] * expected[1] +
    actual[2] * expected[2] +
    actual[3] * expected[3]
  assert.ok(
    Math.abs(Math.abs(dot) - 1) <= eps,
    `${label}: expected dot=±1, got ${dot} (actual=${actual}, expected=${expected})`,
  )
}

function createMockViewerEnvironment({ reducedMotion = false, clientWidth = 800, clientHeight = 600 } = {}) {
  const rafCallbacks = new Map()
  let nextRafId = 1

  function makeElement(tag) {
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      dataset: {},
      width: 0,
      height: 0,
      clientWidth,
      clientHeight,
      addEventListener() {},
      removeEventListener() {},
      replaceChildren(...nodes) {
        this.children = nodes
      },
      focus() {},
      setPointerCapture() {},
      getContext(type) {
        return type === '2d' ? ctx2d : null
      },
    }
    const ctx2d = {
      canvas: el,
      clearRect() {},
      fillRect() {},
      createImageData(w, h) {
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }
      },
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
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
    }
    return el
  }

  const host = makeElement('div')
  const prev = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    ResizeObserver: Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver'),
    IntersectionObserver: Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver'),
    requestAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'),
    cancelAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame'),
    devicePixelRatio: Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio'),
  }

  const fakeDocument = {
    hidden: false,
    createElement: makeElement,
    addEventListener() {},
    removeEventListener() {},
  }
  const fakeWindow = {
    setTimeout,
    clearTimeout,
    matchMedia(query) {
      return {
        matches: reducedMotion && query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }
    },
  }
  class FakeResizeObserver {
    observe() {}
    disconnect() {}
  }
  class FakeIntersectionObserver {
    constructor(cb) {
      this.cb = cb
    }
    observe() {}
    disconnect() {}
  }

  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: fakeDocument })
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: fakeWindow })
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: FakeResizeObserver })
  Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: FakeIntersectionObserver })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    writable: true,
    value: cb => {
      const id = nextRafId++
      rafCallbacks.set(id, cb)
      return id
    },
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    writable: true,
    value: id => {
      rafCallbacks.delete(id)
    },
  })
  Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, writable: true, value: 1 })

  const stepFrame = nowMs => {
    const entries = [...rafCallbacks.entries()]
    rafCallbacks.clear()
    for (const [, cb] of entries) {
      cb(nowMs)
    }
    return entries.length
  }

  const restore = () => {
    for (const [k, d] of Object.entries(prev)) {
      if (d) Object.defineProperty(globalThis, k, d)
      else delete globalThis[k]
    }
  }

  return { host, stepFrame, pendingFrames: () => rafCallbacks.size, restore }
}

// ---------------------------------------------------------------------------
// 1. Pure OrientationGizmo helpers & Three.js Matrix4.lookAt consistency
// ---------------------------------------------------------------------------

test('axisTargetQuaternion & getAxisTargetQuaternion match Three.js Matrix4.lookAt for all 6 axes', () => {
  const { axisTargetQuaternion, HOME_CAMERA_QUATERNION } = gizmoMod
  const { getAxisTargetQuaternion } = engineMod

  const expected = [
    ['posX', [1, 0, 0], [0, 0, 1]],
    ['negX', [-1, 0, 0], [0, 0, 1]],
    ['posY', [0, 1, 0], [0, 0, 1]],
    ['negY', [0, -1, 0], [0, 0, 1]],
    ['posZ', [0, 0, 1], [0, 1, 0]],
    ['negZ', [0, 0, -1], [0, 1, 0]],
  ]

  for (const [axis, eye, up] of expected) {
    const m = new THREE.Matrix4().lookAt(
      new THREE.Vector3(...eye),
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(...up),
    )
    const threeQuat = new THREE.Quaternion().setFromRotationMatrix(m)
    const threeArr = [threeQuat.x, threeQuat.y, threeQuat.z, threeQuat.w]

    const gizmoQ = axisTargetQuaternion(axis)
    const engineQ = getAxisTargetQuaternion(axis)

    assertQuatEquiv(gizmoQ, threeArr, 1e-6, `OrientationGizmo.axisTargetQuaternion(${axis})`)
    assertQuatEquiv(engineQ, threeArr, 1e-6, `engine.getAxisTargetQuaternion(${axis})`)
    assertQuatEquiv(gizmoQ, engineQ, 1e-6, `gizmo vs engine (${axis})`)

    // Camera forward (0, 0, -1) transformed by target quaternion must point toward origin (-eye)
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(threeQuat)
    assert.ok(
      forward.distanceTo(new THREE.Vector3(-eye[0], -eye[1], -eye[2])) < 1e-6,
      `${axis}: camera forward points toward origin`,
    )
  }

  const homeMat = new THREE.Matrix4().lookAt(
    new THREE.Vector3(4, -7, 3.6),
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, 1),
  )
  const homeThree = new THREE.Quaternion().setFromRotationMatrix(homeMat)
  assertQuatEquiv(
    HOME_CAMERA_QUATERNION,
    [homeThree.x, homeThree.y, homeThree.z, homeThree.w],
    1e-6,
    'HOME_CAMERA_QUATERNION',
  )
})

test('projectGizmoAxes sorts back-to-front by vz and aligns view axes accurately', () => {
  const { projectGizmoAxes, axisTargetQuaternion, HOME_CAMERA_QUATERNION } = gizmoMod

  // Check back-to-front ordering across multiple orientations
  const orientations = [
    [0, 0, 0, 1],
    HOME_CAMERA_QUATERNION,
    axisTargetQuaternion('posX'),
    axisTargetQuaternion('negX'),
    axisTargetQuaternion('posY'),
    axisTargetQuaternion('negY'),
    axisTargetQuaternion('posZ'),
    axisTargetQuaternion('negZ'),
  ]

  for (const q of orientations) {
    const nodes = projectGizmoAxes(q)
    assert.equal(nodes.length, 6)
    for (let i = 1; i < nodes.length; i++) {
      assert.ok(nodes[i - 1].vz <= nodes[i].vz + 1e-9, 'nodes must be sorted back-to-front by vz')
    }
    for (const n of nodes) {
      assert.ok(Math.abs(Math.hypot(n.vx, n.vy, n.vz) - 1) < 1e-6, `${n.code}: unit vector length`)
    }
  }

  // When looking from +X (up = +Z): +X faces camera (vz=+1), +Y points right (+vx), +Z points up (+vy)
  const posXNodes = projectGizmoAxes(axisTargetQuaternion('posX'))
  const byCode = Object.fromEntries(posXNodes.map(n => [n.code, n]))
  assert.ok(Math.abs(byCode['+X'].vz - 1) < 1e-6)
  assert.ok(Math.abs(byCode['-X'].vz + 1) < 1e-6)
  assert.ok(Math.abs(byCode['+Y'].vx - 1) < 1e-6)
  assert.ok(Math.abs(byCode['+Z'].vy - 1) < 1e-6)
  assert.equal(posXNodes.at(-1).code, '+X')
  assert.equal(posXNodes[0].code, '-X')

  // When looking from -Y (front view, up = +Z): -Y faces camera (+vz), +X points right (+vx), +Z points up (+vy)
  const negYNodes = projectGizmoAxes(axisTargetQuaternion('negY'))
  const byCodeY = Object.fromEntries(negYNodes.map(n => [n.code, n]))
  assert.ok(Math.abs(byCodeY['-Y'].vz - 1) < 1e-6)
  assert.ok(Math.abs(byCodeY['+X'].vx - 1) < 1e-6)
  assert.ok(Math.abs(byCodeY['+Z'].vy - 1) < 1e-6)
  assert.equal(negYNodes.at(-1).code, '-Y')
})

test('hitTestGizmoAxes selects frontmost overlapping node and returns null outside hit radius', () => {
  const { projectGizmoAxes, hitTestGizmoAxes, axisTargetQuaternion, GIZMO_CENTER } = gizmoMod

  // Looking from +Z: +Z (vz=+1) and -Z (vz=-1) overlap at center (48, 48)
  const nodesPosZ = projectGizmoAxes(axisTargetQuaternion('posZ'))
  const hitPosZ = hitTestGizmoAxes(nodesPosZ, GIZMO_CENTER, GIZMO_CENTER)
  assert.ok(hitPosZ)
  assert.equal(hitPosZ.code, '+Z')

  // Looking from -Z: -Z (vz=+1) is frontmost at center
  const nodesNegZ = projectGizmoAxes(axisTargetQuaternion('negZ'))
  const hitNegZ = hitTestGizmoAxes(nodesNegZ, GIZMO_CENTER, GIZMO_CENTER)
  assert.ok(hitNegZ)
  assert.equal(hitNegZ.code, '-Z')

  // Far outside gizmo returns null
  assert.equal(hitTestGizmoAxes(nodesPosZ, 2, 2), null)
})

// ---------------------------------------------------------------------------
// 2. OrientationGizmo SSR rendering
// ---------------------------------------------------------------------------

test('OrientationGizmo renders all 6 data-axis buttons and SVG nodes cleanly when viewer is null', () => {
  const { OrientationGizmo } = gizmoMod

  for (const lang of ['en', 'zh']) {
    const html = renderToStaticMarkup(React.createElement(OrientationGizmo, { viewer: null, lang }))
    assert.ok(html.includes('class="gizmo"'))
    for (const code of ['+X', '-X', '+Y', '-Y', '+Z', '-Z']) {
      assert.ok(html.includes(`data-axis="${code}"`), `${lang}: missing data-axis="${code}"`)
      assert.ok(html.includes(`data-gizmo-node="${code}"`), `${lang}: missing data-gizmo-node="${code}"`)
    }
  }
})

test('OrientationGizmo renders matte-anodized CAD triad, clamped stems, and node-disc-first DOM order', () => {
  const { OrientationGizmo, axisTargetQuaternion, projectGizmoAxes, GIZMO_CENTER, GIZMO_RADIUS } = gizmoMod

  const htmlHome = renderToStaticMarkup(React.createElement(OrientationGizmo, { viewer: null, lang: 'en' }))
  // Non-plastic material invariants: linear anodized gradients, no glossy radialGradient, no dashed negative stems
  assert.equal(htmlHome.includes('<radialGradient'), false, 'must not render glossy radialGradient')
  assert.equal(htmlHome.includes('stroke-dasharray'), false, 'must not render dashed negative stems')
  assert.ok(htmlHome.includes('<linearGradient'), 'must use vertical linearGradient anodized fills')
  assert.ok(htmlHome.includes('class="gizmo-backdrop"'), 'must render machined backdrop')
  assert.ok(htmlHome.includes('class="gizmo-reticle"'), 'must render orbital guide reticle')
  assert.ok(htmlHome.includes(`r="${GIZMO_RADIUS}"`), 'reticle must match GIZMO_RADIUS')
  assert.ok(htmlHome.includes('class="gizmo-hub"'), 'must render layered origin hub')
  assert.ok(htmlHome.includes('r="2.5"'), 'origin hub must have r=2.5')

  // Verify each g[data-gizmo-node] has its node disc <circle> first and stems never invert
  const posZQuat = axisTargetQuaternion('posZ')
  const mockViewer = {
    getCameraQuaternion: () => posZQuat,
    onCameraChange: () => () => {},
    alignAxis: () => {},
    orbitBy: () => {},
  }
  const htmlPosZ = renderToStaticMarkup(React.createElement(OrientationGizmo, { viewer: mockViewer, lang: 'en' }))
  const projectedPosZ = new Map(projectGizmoAxes(posZQuat).map(n => [n.code, n]))

  for (const code of ['+X', '-X', '+Y', '-Y', '+Z', '-Z']) {
    const groupMatch = htmlPosZ.match(new RegExp(`<g[^>]*data-gizmo-node="${code.replace('+', '\\+')}"[^>]*>([\\s\\S]*?)</g>`))
    assert.ok(groupMatch, `missing group for ${code}`)
    const body = groupMatch[1]
    const firstCircle = body.match(/<circle\b([^>]*)>/)
    assert.ok(firstCircle, `${code}: missing node disc <circle>`)
    const cx = Number(firstCircle[1].match(/cx="([^"]+)"/)?.[1])
    const cy = Number(firstCircle[1].match(/cy="([^"]+)"/)?.[1])
    const expectedNode = projectedPosZ.get(code)
    assert.ok(Math.abs(cx - expectedNode.x) < 1e-4, `${code}: first circle cx matches projected x`)
    assert.ok(Math.abs(cy - expectedNode.y) < 1e-4, `${code}: first circle cy matches projected y`)

    const lineMatch = body.match(/<line\b([^>]*)>/)
    if (code === '+Z' || code === '-Z') {
      // Foreshortened directly at center (48, 48): stem must be omitted rather than inverted
      assert.equal(lineMatch, null, `${code}: foreshortened axis at center must omit inverted stem`)
    } else {
      assert.ok(lineMatch, `${code}: perpendicular axis must render stem`)
      const x1 = Number(lineMatch[1].match(/x1="([^"]+)"/)?.[1])
      const y1 = Number(lineMatch[1].match(/y1="([^"]+)"/)?.[1])
      const x2 = Number(lineMatch[1].match(/x2="([^"]+)"/)?.[1])
      const y2 = Number(lineMatch[1].match(/y2="([^"]+)"/)?.[1])
      const hubDist = Math.hypot(x1 - GIZMO_CENTER, y1 - GIZMO_CENTER)
      assert.ok(Math.abs(hubDist - 2.5) < 1e-3, `${code}: stem starts at hub radius 2.5 (got ${hubDist})`)
      // Direction from start to end must agree with direction from center to node
      const dot = (x2 - x1) * (expectedNode.x - GIZMO_CENTER) + (y2 - y1) * (expectedNode.y - GIZMO_CENTER)
      assert.ok(dot > 0, `${code}: stem direction must not be inverted`)
    }
  }
})

// ---------------------------------------------------------------------------
// 3. ViewAction & Viewer camera math contracts in engine.ts / style.ts
// ---------------------------------------------------------------------------

test('style.ts initialLook and ViewAction axis extensions work with Viewer camera slerp, snap, and orbitBy', () => {
  assert.ok(styleMod.initialLook)
  assert.equal(typeof styleMod.initialLook.transitions, 'boolean')

  const model = buffers(build(parse('AAA'), defaults))

  // Part A: reduced-motion immediate snap + all ViewAction axis aliases + orbitBy + onCameraChange
  {
    const env = createMockViewerEnvironment({ reducedMotion: true })
    try {
      const reports = []
      const errors = []
      const viewer = new engineMod.Viewer(
        env.host,
        (backend, zoom, metrics) => reports.push({ backend, zoom, metrics }),
        msg => errors.push(msg),
      )

      const changes = []
      const unsub = viewer.onCameraChange(q => changes.push(q))

      assertQuatEquiv(viewer.getCameraQuaternion(), gizmoMod.HOME_CAMERA_QUATERNION, 1e-6, 'initial home quat')

      // setModel triggers synchronous initial draw (CPU fallback in Node)
      viewer.setModel(model, true, 'none')
      assert.ok(reports.length >= 1, 'initial setModel produces synchronous render metrics report')
      assert.equal(errors.length, 0)

      // Test all 6 axis alignments + legacy aliases ('front', 'right', 'top')
      const axisPairs = [
        ['posX', 'posX'],
        ['negX', 'negX'],
        ['posY', 'posY'],
        ['negY', 'negY'],
        ['posZ', 'posZ'],
        ['negZ', 'negZ'],
        ['front', 'negY'],
        ['right', 'posX'],
        ['top', 'posZ'],
      ]
      for (const [actionName, axisKey] of axisPairs) {
        viewer.action(actionName)
        assertQuatEquiv(
          viewer.getCameraQuaternion(),
          engineMod.getAxisTargetQuaternion(axisKey),
          1e-6,
          `reduced-motion action(${actionName})`,
        )
      }

      // Unsubscribe stops future notifications; orbitBy rotates away from posZ
      const countBeforeOrbit = changes.length
      viewer.orbitBy(18, -12, 96)
      assert.ok(changes.length > countBeforeOrbit, 'orbitBy emits camera change')
      const afterOrbit = viewer.getCameraQuaternion()
      const dot =
        afterOrbit[0] * engineMod.getAxisTargetQuaternion('posZ')[0] +
        afterOrbit[1] * engineMod.getAxisTargetQuaternion('posZ')[1] +
        afterOrbit[2] * engineMod.getAxisTargetQuaternion('posZ')[2] +
        afterOrbit[3] * engineMod.getAxisTargetQuaternion('posZ')[3]
      assert.ok(Math.abs(dot) < 0.999, 'orbitBy must rotate camera away from +Z')

      unsub()
      const countAfterUnsub = changes.length
      viewer.action('reset')
      assert.equal(changes.length, countAfterUnsub, 'unsubscribed listener receives no further updates')
      assertQuatEquiv(viewer.getCameraQuaternion(), gizmoMod.HOME_CAMERA_QUATERNION, 1e-6, 'reset restores home')

      viewer.dispose()
    } finally {
      env.restore()
    }
  }

  // Part B: non-reduced-motion smooth slerp convergence and cancellation by manual orbitBy
  {
    const env = createMockViewerEnvironment({ reducedMotion: false })
    try {
      const viewer = new engineMod.Viewer(env.host, () => {}, () => {})
      viewer.setModel(model, true, 'none')

      const targetPosX = engineMod.getAxisTargetQuaternion('posX')
      viewer.alignAxis('posX')
      assert.ok(env.pendingFrames() > 0, 'alignAxis schedules animation frame')

      // Advance in 20ms steps (~0.28s total -> 16 frames = 320ms)
      let t = 100
      for (let i = 0; i < 20 && env.pendingFrames() > 0; i++) {
        t += 20
        env.stepFrame(t)
      }
      assertQuatEquiv(viewer.getCameraQuaternion(), targetPosX, 1e-5, 'slerp converges to posX')

      // Start another slerp to negY and cancel mid-flight via orbitBy
      viewer.alignAxis('negY')
      env.stepFrame(t + 20)
      env.stepFrame(t + 40)
      viewer.orbitBy(24, 0, 96)
      const cancelledQuat = viewer.getCameraQuaternion()
      env.stepFrame(t + 60)
      // Should stay at manual orbit orientation, not jump to negY
      assertQuatEquiv(viewer.getCameraQuaternion(), cancelledQuat, 1e-6, 'orbitBy cancels rotInterp')

      viewer.dispose()
    } finally {
      env.restore()
    }
  }
})
