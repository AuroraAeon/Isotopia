import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server
let mod

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  mod = await server.ssrLoadModule('/src/ui/sidebarResize.ts')
})

after(async () => {
  await server?.close()
})

function createMockStorage({ throwOnGet = false, throwOnSet = false } = {}) {
  const map = new Map()
  return {
    getItem(key) {
      if (throwOnGet) throw new Error('SecurityError: storage disabled')
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      if (throwOnSet) {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      map.set(key, String(value))
    },
    removeItem(key) {
      map.delete(key)
    },
    clear() {
      map.clear()
    },
    _dump() {
      return map
    },
  }
}

async function withMockStorage(storageValue, fn) {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  if (typeof storageValue === 'function') {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: storageValue,
    })
  } else {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: storageValue,
    })
  }
  try {
    return await fn()
  } finally {
    if (desc) {
      Object.defineProperty(globalThis, 'localStorage', desc)
    } else {
      delete globalThis.localStorage
    }
  }
}

test('constants match Isotopia R4 specification', () => {
  assert.equal(mod.SIDEBAR_MIN_WIDTH, 220)
  assert.equal(mod.SIDEBAR_DEFAULT_WIDTH, 280)
  assert.equal(mod.SIDEBAR_MAX_WIDTH, 440)
  assert.equal(mod.SIDEBAR_COLLAPSE_THRESHOLD, 110)
  assert.equal(mod.SIDEBAR_EXPAND_THRESHOLD, 220)
  assert.equal(mod.MIN_STAGE_WIDTH, 320)
  assert.equal(mod.SIDEBAR_BUTTON_TRANSITION_MS, 240)
  assert.equal(mod.SIDEBAR_DRAG_TRANSITION_MS, 90)
  assert.ok(mod.SIDEBAR_DRAG_TRANSITION_MS < mod.SIDEBAR_BUTTON_TRANSITION_MS)
  assert.equal(mod.SIDEBAR_STORAGE, 'isotopia.sidebar.v1')
  assert.equal(mod.SIDEBAR_WIDTH_STORAGE, 'isotopia.sidebar.width.v1')
})

test('getEffectiveMaxWidth reserves MIN_STAGE_WIDTH and clamps between 220 and 440', () => {
  assert.equal(mod.getEffectiveMaxWidth(1440, 380), 440)
  assert.equal(mod.getEffectiveMaxWidth(1000, 380), 300)
  assert.equal(mod.getEffectiveMaxWidth(1000.9, 380), 300)
  assert.equal(mod.getEffectiveMaxWidth(860, 350), 220)
  assert.equal(mod.getEffectiveMaxWidth(600, 350), 220)
  assert.equal(mod.getEffectiveMaxWidth(1200, 0), 440)
  assert.equal(mod.getEffectiveMaxWidth(700, 0), 380)
  assert.equal(mod.getEffectiveMaxWidth(Number.NaN, 350), 220)
  assert.equal(mod.getEffectiveMaxWidth(1000, Number.NaN), 440)
  assert.equal(mod.getEffectiveMaxWidth(1000, -100), 440)
})

test('clampSidebarWidth bounds, rounds, and guards invalid numbers', () => {
  assert.equal(mod.clampSidebarWidth(280, 440), 280)
  assert.equal(mod.clampSidebarWidth(280.6, 440), 281)
  assert.equal(mod.clampSidebarWidth(150, 440), 220)
  assert.equal(mod.clampSidebarWidth(500, 440), 440)
  assert.equal(mod.clampSidebarWidth(360, 310), 310)
  assert.equal(mod.clampSidebarWidth(300, 180), 220)
  assert.equal(mod.clampSidebarWidth(Number.NaN, 350), 280)
  assert.equal(mod.clampSidebarWidth(Number.NaN, 250), 250)
  assert.equal(mod.clampSidebarWidth(Number.POSITIVE_INFINITY, 350), 280)
})

test('computeSidebarGrabOffset clamps to [-8, 8] when open and resets when closed', () => {
  assert.equal(mod.computeSidebarGrabOffset(true, 283, 280), 3)
  assert.equal(mod.computeSidebarGrabOffset(true, 275, 280), -5)
  assert.equal(mod.computeSidebarGrabOffset(true, 310, 280), 8)
  assert.equal(mod.computeSidebarGrabOffset(true, 250, 280), -8)
  assert.equal(mod.computeSidebarGrabOffset(false, 5, 280), 0)
  assert.equal(mod.computeSidebarGrabOffset(true, Number.NaN, 280), 0)
  assert.equal(mod.resetSidebarGrabOffset(), 0)
})

test('stepSidebarDrag provides 1:1 tracking, clamping in [110..220), and collapse below 110', () => {
  // 1:1 tracking in [220, maxWidth]
  let step = mod.stepSidebarDrag({ open: true, width: 280 }, 305)
  assert.deepEqual(step, { open: true, width: 305, grabOffset: 0, event: 'resize' })

  step = mod.stepSidebarDrag(step, 345)
  assert.deepEqual(step, { open: true, width: 345, grabOffset: 0, event: 'resize' })

  // Respects live maxWidth
  step = mod.stepSidebarDrag(step, 410, { maxWidth: 360 })
  assert.deepEqual(step, { open: true, width: 360, grabOffset: 0, event: 'resize' })

  // Clamps at 220 across [110, 220)
  for (const x of [220, 219, 180, 140, 110]) {
    step = mod.stepSidebarDrag(step, x, { maxWidth: 360 })
    assert.deepEqual(step, { open: true, width: 220, grabOffset: 0, event: 'resize' })
  }

  // Collapses below 110 while preserving last valid expanded width
  step = mod.stepSidebarDrag({ open: true, width: 280 }, 109)
  assert.deepEqual(step, { open: false, width: 280, grabOffset: 0, event: 'collapse' })

  step = mod.stepSidebarDrag({ open: true, width: 220 }, -20)
  assert.deepEqual(step, { open: false, width: 220, grabOffset: 0, event: 'collapse' })
})

test('stepSidebarDrag enforces outward hysteresis loop and resumes 1:1 tracking after expand', () => {
  const grabOffset = mod.computeSidebarGrabOffset(true, 284, 280)
  assert.equal(grabOffset, 4)

  // First drag frame at pointerdown X produces zero jump
  let step = mod.stepSidebarDrag({ open: true, width: 280, grabOffset }, 284)
  assert.deepEqual(step, { open: true, width: 280, grabOffset: 4, event: 'resize' })

  // Dragging inward by 30px changes width by exactly 30px
  step = mod.stepSidebarDrag(step, 254)
  assert.deepEqual(step, { open: true, width: 250, grabOffset: 4, event: 'resize' })

  // Dragging inward to effectiveX = 150 clamps at 220
  step = mod.stepSidebarDrag(step, 154)
  assert.deepEqual(step, { open: true, width: 220, grabOffset: 4, event: 'resize' })

  // Crossing effectiveX < 110 triggers collapse and resets grabOffset to 0
  step = mod.stepSidebarDrag(step, 113) // effectiveX = 109
  assert.deepEqual(step, { open: false, width: 220, grabOffset: 0, event: 'collapse' })

  // Dragging back outward while still held stays collapsed throughout [0..219]
  for (const x of [60, 109, 110, 150, 215, 219]) {
    step = mod.stepSidebarDrag(step, x, { maxWidth: 400 })
    assert.deepEqual(step, { open: false, width: 220, grabOffset: 0, event: 'hold-collapsed' })
  }

  // Crossing 220 expands with event: 'expand' and tracks 1:1 thereafter
  step = mod.stepSidebarDrag(step, 220, { maxWidth: 400 })
  assert.deepEqual(step, { open: true, width: 220, grabOffset: 0, event: 'expand' })

  step = mod.stepSidebarDrag(step, 275, { maxWidth: 400 })
  assert.deepEqual(step, { open: true, width: 275, grabOffset: 0, event: 'resize' })

  // Expand directly past 220 clamps to maxWidth if viewport is narrow
  const narrowExpand = mod.stepSidebarDrag({ open: false, width: 280 }, 350, { maxWidth: 300 })
  assert.deepEqual(narrowExpand, { open: true, width: 300, grabOffset: 0, event: 'expand' })
})

test('stepSidebarDrag handles non-finite inputs and ignored grabOffset when collapsed', () => {
  const collapsed = mod.stepSidebarDrag(
    { open: false, width: 280, grabOffset: 8 },
    215,
    { grabOffset: -8 },
  )
  assert.deepEqual(collapsed, { open: false, width: 280, grabOffset: 0, event: 'hold-collapsed' })

  const nanOpen = mod.stepSidebarDrag({ open: true, width: 310, grabOffset: 3 }, Number.NaN)
  assert.deepEqual(nanOpen, { open: true, width: 310, grabOffset: 3, event: 'resize' })

  const nanClosed = mod.stepSidebarDrag({ open: false, width: 310 }, Number.NaN)
  assert.deepEqual(nanClosed, { open: false, width: 310, grabOffset: 0, event: 'hold-collapsed' })
})

test('drag transition timing helpers coordinate dragSnapActive across mid-flight release and completion', () => {
  // Active 1:1 resize uses 0ms transition
  assert.deepEqual(mod.getDragStepTransition('resize', false), {
    transitionMode: 'none',
    dragSnapActive: false,
    startSnapTimer: false,
  })

  // Collapse or expand starts 90ms drag snap
  assert.deepEqual(mod.getDragStepTransition('collapse', false), {
    transitionMode: 'drag',
    dragSnapActive: true,
    startSnapTimer: true,
  })
  assert.deepEqual(mod.getDragStepTransition('expand', false), {
    transitionMode: 'drag',
    dragSnapActive: true,
    startSnapTimer: true,
  })

  // Subsequent pointermove during 90ms expand snap keeps 'drag' mode without restarting timer
  assert.deepEqual(mod.getDragStepTransition('resize', true), {
    transitionMode: 'drag',
    dragSnapActive: true,
    startSnapTimer: false,
  })

  // Pointer release mid-flight preserves 'drag'; normal release restores 'button'
  assert.equal(mod.getDragEndTransition(true), 'drag')
  assert.equal(mod.getDragEndTransition(false), 'button')

  // Snap completion switches to 'none' if pointer still held, 'button' if released
  assert.deepEqual(mod.getDragSnapCompleteTransition(true), {
    transitionMode: 'none',
    dragSnapActive: false,
  })
  assert.deepEqual(mod.getDragSnapCompleteTransition(false), {
    transitionMode: 'button',
    dragSnapActive: false,
  })
})

test('localStorage helpers read/write safely and tolerate invalid values or throwing storage', async () => {
  const storage = createMockStorage()
  await withMockStorage(storage, () => {
    // Defaults when empty
    assert.equal(mod.readSidebarOpen(), true)
    assert.equal(mod.readSidebarOpen(false), false)
    assert.equal(mod.readSidebarWidth(), 280)
    assert.equal(mod.readSidebarWidth(260, 280), 260)

    // Round-trip writes & reads
    assert.equal(mod.writeSidebarOpen(false), true)
    assert.equal(mod.readSidebarOpen(true), false)
    assert.equal(mod.writeSidebarOpen(true), true)
    assert.equal(mod.readSidebarOpen(false), true)

    assert.equal(mod.writeSidebarWidth(332), true)
    assert.equal(mod.readSidebarWidth(), 332)

    // Clamping on write & read
    assert.equal(mod.writeSidebarWidth(900), true)
    assert.equal(storage.getItem(mod.SIDEBAR_WIDTH_STORAGE), '440')
    assert.equal(mod.readSidebarWidth(350), 350)

    assert.equal(mod.writeSidebarWidth(100), true)
    assert.equal(storage.getItem(mod.SIDEBAR_WIDTH_STORAGE), '220')
    assert.equal(mod.readSidebarWidth(), 220)

    // Legacy open values
    for (const [raw, expected] of [
      ['false', false],
      ['0', false],
      ['closed', false],
      [' CLOSED ', false],
      ['true', true],
      ['1', true],
      ['open', true],
      ['invalid', true],
    ]) {
      storage.setItem(mod.SIDEBAR_STORAGE, raw)
      assert.equal(mod.readSidebarOpen(true), expected)
    }

    // Invalid width strings fall back safely
    for (const bad of ['', '   ', 'abc', '280px', '-50', '0', 'NaN', 'Infinity', '0x100']) {
      storage.setItem(mod.SIDEBAR_WIDTH_STORAGE, bad)
      assert.equal(mod.readSidebarWidth(440, 280), 280)
    }

    // Out-of-bounds positive numeric strings clamp on read
    storage.setItem(mod.SIDEBAR_WIDTH_STORAGE, '150')
    assert.equal(mod.readSidebarWidth(), 220)
    storage.setItem(mod.SIDEBAR_WIDTH_STORAGE, '600')
    assert.equal(mod.readSidebarWidth(), 440)

    // Reject non-finite writes
    assert.equal(mod.writeSidebarWidth(Number.NaN), false)
    assert.equal(mod.writeSidebarWidth(Number.POSITIVE_INFINITY), false)
  })

  // Missing localStorage
  await withMockStorage(undefined, () => {
    assert.equal(mod.readSidebarOpen(true), true)
    assert.equal(mod.readSidebarOpen(false), false)
    assert.equal(mod.writeSidebarOpen(false), false)
    assert.equal(mod.readSidebarWidth(), 280)
    assert.equal(mod.writeSidebarWidth(300), false)
  })

  // Throwing localStorage getter
  await withMockStorage(() => {
    throw new Error('SecurityError')
  }, () => {
    assert.equal(mod.readSidebarOpen(false), false)
    assert.equal(mod.writeSidebarOpen(true), false)
    assert.equal(mod.readSidebarWidth(), 280)
    assert.equal(mod.writeSidebarWidth(300), false)
  })

  // Throwing getItem / setItem
  await withMockStorage(createMockStorage({ throwOnGet: true, throwOnSet: true }), () => {
    assert.equal(mod.readSidebarOpen(true), true)
    assert.equal(mod.writeSidebarOpen(false), false)
    assert.equal(mod.readSidebarWidth(320, 280), 280)
    assert.equal(mod.writeSidebarWidth(300), false)
  })
})
