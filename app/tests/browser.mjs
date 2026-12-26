import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { preview } from 'vite'

const server = await preview({ preview: { port: 0, host: '127.0.0.1' } })
const baseUrl = server.resolvedUrls.local[0]
const screenshotDir = process.env.ISOTOPIA_SCREENSHOT_DIR?.trim() || ''
const capturedScreenshots = []

let browser
const tempFiles = []
let expectContextLoss = false
const pageErrors = []
const consoleErrors = []

async function launchBrowser() {
  try {
    return await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: ['--enable-unsafe-swiftshader'],
    })
  } catch {
    return await chromium.launch({
      headless: true,
      args: ['--enable-unsafe-swiftshader'],
    })
  }
}

async function readDownloadText(download) {
  const target = path.join(os.tmpdir(), `isotopia-e2e-${Date.now()}-${download.suggestedFilename()}`)
  tempFiles.push(target)
  await download.saveAs(target)
  return readFileSync(target, 'utf8')
}

async function readDownloadBytes(download) {
  const target = path.join(os.tmpdir(), `isotopia-e2e-${Date.now()}-${download.suggestedFilename()}`)
  tempFiles.push(target)
  await download.saveAs(target)
  return readFileSync(target)
}

async function getMetrics(page) {
  return page.locator('.metrics dd').allInnerTexts()
}

function toDisplayKnotText(query) {
  return query.replace(/_(\d+)/g, (_, digits) =>
    Array.from(digits, (d) => '₀₁₂₃₄₅₆₇₈₉'[Number(d)]).join(''),
  )
}

async function ensureDesktopSidebarOpen(page) {
  if ((await page.locator('main').getAttribute('data-sidebar')) !== 'true') {
    await page.locator('button.sidebar-toggle').click()
    await page.waitForFunction(() => document.querySelector('main')?.getAttribute('data-sidebar') === 'true')
    await page.waitForTimeout(280)
  }
}

async function prepareSidebarKnotSearch(page, query, expectedMatch = toDisplayKnotText(query)) {
  await ensureDesktopSidebarOpen(page)
  const sidebar = page.locator('.knot-sidebar')
  const search = sidebar.locator('input[type="search"]')
  await search.fill(query)
  await page.waitForFunction(
    (match) => {
      const items = document.querySelectorAll('.knot-sidebar .knot-item-select')
      return items.length > 0 && [...items].some((el) => (el.textContent ?? '').includes(match))
    },
    expectedMatch,
  )
  return sidebar.locator('.knot-item-select', { hasText: expectedMatch }).first()
}

async function clearSidebarSearch(page) {
  const clearBtn = page.locator('.knot-sidebar button[aria-label="Clear search"]')
  if (await clearBtn.count()) {
    await clearBtn.click()
  }
}

async function saveNamedScreenshot(page, fileName, options = {}) {
  if (!screenshotDir) return null
  mkdirSync(screenshotDir, { recursive: true })
  const fullPath = path.join(screenshotDir, fileName)
  await page.screenshot({ path: fullPath, ...options })
  assert.ok(statSync(fullPath).size > 1000, `Screenshot ${fileName} must be non-empty`)
  capturedScreenshots.push(fullPath)
  return fullPath
}

async function getTransition(page) {
  return page.locator('.viewport').evaluate((el) => ({
    state: el.dataset.transitionState ?? '',
    reason: el.dataset.transitionReason ?? '',
    mode: el.dataset.transitionMode ?? '',
    seq: Number(el.dataset.transitionSeq ?? '0'),
  }))
}

async function waitForIdle(page, timeout = 15000) {
  try {
    await page.waitForFunction(() => {
      const vp = document.querySelector('.viewport')
      return vp?.dataset.transitionState === 'idle' && vp?.dataset.transitionReason === 'none'
    }, undefined, { timeout })
  } catch (err) {
    const tr = await getTransition(page).catch(() => null)
    const tel = await page.locator('.telemetry').innerText().catch(() => '')
    throw new Error(`waitForIdle timed out (${timeout}ms): state=${JSON.stringify(tr)} telemetry=${JSON.stringify(tel)}`, { cause: err })
  }
}

async function verifyTransitionCycle(page, triggerFn, {
  expectedReason,
  expectedMetrics,
  checkPixels = false,
  timeout = 15000,
}) {
  await waitForIdle(page, timeout)
  const before = await getTransition(page)
  const restBefore = checkPixels ? await page.locator('.viewport canvas').screenshot() : null

  await triggerFn()

  await page.waitForFunction(
    ({ prevSeq, reason }) => {
      const vp = document.querySelector('.viewport')
      if (!vp) return false
      const st = vp.dataset.transitionState
      const seq = Number(vp.dataset.transitionSeq ?? '0')
      return (st === 'dissolving' || st === 'morphing') && vp.dataset.transitionReason === reason && seq > prevSeq
    },
    { prevSeq: before.seq, reason: expectedReason },
    { timeout },
  )

  let midShot = null
  if (checkPixels) {
    await page.waitForFunction(() => {
      const st = document.querySelector('.viewport')?.dataset.transitionState
      return st === 'morphing' || st === 'settling'
    }, undefined, { timeout }).catch(() => {})
    await page.waitForTimeout(160)
    midShot = await page.locator('.viewport canvas').screenshot()
    assert.notEqual(Buffer.compare(restBefore, midShot), 0, `${expectedReason}: mid-flight canvas pixels must differ from rest-before`)
  }

  await waitForIdle(page, timeout)
  const after = await getTransition(page)
  assert.equal(after.state, 'idle', `${expectedReason}: must settle to idle`)
  assert.equal(after.reason, 'none', `${expectedReason}: reason must reset to none on idle`)
  assert.ok(after.seq > before.seq, `${expectedReason}: transition seq must increment`)

  if (expectedMetrics) {
    await page.waitForFunction(
      (exp) => {
        const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
        return exp.every((v, idx) => dds[idx] === v)
      },
      expectedMetrics,
      { timeout },
    )
  }

  if (checkPixels) {
    const restAfter = await page.locator('.viewport canvas').screenshot()
    assert.notEqual(Buffer.compare(midShot, restAfter), 0, `${expectedReason}: mid-flight canvas pixels must differ from rest-after`)
  }

  return after
}

try {
  browser = await launchBrowser()
  const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    acceptDownloads: true,
  })
  await context.addInitScript(() => {
    const origGetContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      const ctx = origGetContext.call(this, type, attrs)
      if (type === 'webgl2' && ctx) {
        window.__capturedGL = ctx
      }
      return ctx
    }
  })

  const page = await context.newPage()
  const bootJsStatuses = []
  page.on('response', (res) => {
    try {
      if (new URL(res.url()).pathname.endsWith('/boot.js')) bootJsStatuses.push(res.status())
    } catch {}
  })
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text()
      if (expectContextLoss && /CONTEXT_LOST_WEBGL|context lost/i.test(text)) return
      consoleErrors.push(text)
    }
  })

  // Force English locale for deterministic label assertions & capture any CSP violations
  await page.addInitScript(() => {
    window.__cspViolations = []
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push({
        directive: e.violatedDirective,
        blockedURI: e.blockedURI,
        sourceFile: e.sourceFile,
      })
    })
    try { localStorage.setItem('isotopia.lang', 'en') } catch {}
  })

  await page.goto(baseUrl, { waitUntil: 'networkidle' })
  await page.waitForSelector('.viewport:not(.waiting) canvas', { timeout: 10000 })
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return dds.join(',') === '3,4,1,1'
  })
  await waitForIdle(page)

  // 1. Telemetry & zero schematic SVGs in ShapePanel
  const footBackend = await page.locator('.panel-foot > span').nth(0).innerText()
  assert.ok(footBackend === 'WebGL 2' || footBackend === 'CPU', `Unexpected backend: ${footBackend}`)
  const telemetryText = await page.locator('.telemetry').innerText()
  assert.match(telemetryText, /CPU\s+[\d.]+\s+ms/)
  assert.match(telemetryText, /Inv\s+[\d.]+\s+ms/)
  assert.match(telemetryText, /Frame\s+[\d.]+\s+ms/)
  assert.match(telemetryText, /Mesh\s+[\d,]+v\s+·\s+[\d,]+t\s+·\s+\d+L/)

  await page.locator('#tab1').click()
  const ellipseCount = await page.locator('.panel-body svg ellipse').count()
  assert.equal(ellipseCount, 0, 'ShapePanel must contain zero schematic <ellipse> SVGs')
  assert.equal(await page.locator('.layout-options button').count(), 8)

  // 1b. Non-trigger check: ShapePanel slider and Display toggle must NOT increment data-transition-seq or leave idle
  const seqBeforeNonTrigger = (await getTransition(page)).seq
  await page.evaluate((seqBefore) => {
    const vp = document.querySelector('.viewport')
    window.__nonTriggerViolated = false
    window.__nonTriggerObserver = new MutationObserver(() => {
      if (vp.dataset.transitionState !== 'idle' || Number(vp.dataset.transitionSeq ?? '0') !== seqBefore) {
        window.__nonTriggerViolated = true
      }
    })
    window.__nonTriggerObserver.observe(vp, {
      attributes: true,
      attributeFilter: ['data-transition-state', 'data-transition-reason', 'data-transition-seq'],
    })
  }, seqBeforeNonTrigger)

  const widthSlider = page.locator('label.slider', { hasText: 'Width' }).locator('input[type="range"]')
  await widthSlider.fill('1.15')
  await page.waitForTimeout(250)

  await page.locator('#tab2').click()
  await page.getByLabel('Grid').click()
  await page.waitForTimeout(250)
  await page.getByLabel('Grid').click()
  await page.waitForTimeout(150)

  const nonTriggerViolated = await page.evaluate(() => {
    window.__nonTriggerObserver?.disconnect()
    delete window.__nonTriggerObserver
    return window.__nonTriggerViolated
  })
  assert.equal(nonTriggerViolated, false, 'ShapePanel slider and Display toggle must not trigger particle transition')
  assert.deepEqual(await getTransition(page), { state: 'idle', reason: 'none', mode: 'global', seq: seqBeforeNonTrigger })

  // 1b-2. Display -> Transitions controls: sliders do not trigger transitions, Preview runs full cycle, fast vs slow timing, off-toggle instant switch, and Reset
  const transGroup = page.locator('section.group', { has: page.getByRole('heading', { name: 'Transitions' }) })
  const dissolveInput = transGroup.locator('label.slider', { hasText: 'Dissolve' }).locator('input[type="range"]')
  const flightInput = transGroup.locator('label.slider', { hasText: 'Flight' }).locator('input[type="range"]')
  const solidifyInput = transGroup.locator('label.slider', { hasText: 'Solidify' }).locator('input[type="range"]')
  const readout = transGroup.locator('p.micro')
  const previewBtn = transGroup.getByRole('button', { name: 'Preview' })
  const resetTransBtn = transGroup.getByRole('button', { name: 'Reset' })
  const transToggle = transGroup.getByLabel('Particle transitions')

  const readoutBefore = await readout.innerText()
  const seqBeforeSliders = (await getTransition(page)).seq
  await dissolveInput.fill('-1')
  await solidifyInput.fill('1')
  await page.waitForTimeout(150)
  const readoutAfter = await readout.innerText()
  assert.notEqual(readoutAfter, readoutBefore, 'Transition speed sliders must update live timing readout')
  assert.deepEqual(await getTransition(page), { state: 'idle', reason: 'none', mode: 'global', seq: seqBeforeSliders })

  // Preview runs a full knot-switch transition cycle
  await verifyTransitionCycle(page, () => previewBtn.click(), { expectedReason: 'knot-switch' })

  // Compare actual cycle time: fast (4x all) vs slow (0.25x dissolve & solidify, 4x flight)
  await dissolveInput.fill('2')
  await flightInput.fill('2')
  await solidifyInput.fill('2')
  const fastStart = Date.now()
  await verifyTransitionCycle(page, () => previewBtn.click(), { expectedReason: 'knot-switch' })
  const fastMs = Date.now() - fastStart

  await dissolveInput.fill('-2')
  await flightInput.fill('2')
  await solidifyInput.fill('-2')
  const slowStart = Date.now()
  await verifyTransitionCycle(page, () => previewBtn.click(), { expectedReason: 'knot-switch', timeout: 20000 })
  const slowMs = Date.now() - slowStart
  assert.ok(slowMs > fastMs + 600, `Expected slow (${slowMs}ms) > fast (${fastMs}ms) + 600ms`)

  // Toggling Particle transitions off settles knot switch instantaneously without flight
  await transToggle.click()
  assert.match(await readout.innerText(), /transitions off/i)
  const knot51Instant = await prepareSidebarKnotSearch(page, '5_1')
  const seqBeforeDisabled = (await getTransition(page)).seq
  await page.evaluate(() => {
    const vp = document.querySelector('.viewport')
    window.__disabledSawFlight = false
    window.__disabledObserver = new MutationObserver(() => {
      const st = vp.dataset.transitionState
      if (st === 'dissolving' || st === 'morphing') window.__disabledSawFlight = true
    })
    window.__disabledObserver.observe(vp, { attributes: true, attributeFilter: ['data-transition-state'] })
  })
  await page.locator('#tab0').click()
  await knot51Instant.click()
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return dds.join(',') === '2,5,1,2'
  }, undefined, { timeout: 3000 })
  await waitForIdle(page, 1000)
  await clearSidebarSearch(page)
  const disabledSawFlight = await page.evaluate(() => {
    window.__disabledObserver?.disconnect()
    delete window.__disabledObserver
    return window.__disabledSawFlight
  })
  assert.equal(disabledSawFlight, false, 'Disabled transitions toggle must settle instantaneously')
  assert.deepEqual(await getTransition(page), { state: 'idle', reason: 'none', mode: 'global', seq: seqBeforeDisabled })

  // Reset restores defaults (enabled + 1x outputs) and switch back to Figure eight
  await page.locator('#tab2').click()
  await resetTransBtn.click()
  assert.equal(await transToggle.isChecked(), true)
  assert.equal(await transGroup.locator('label.slider', { hasText: 'Dissolve' }).locator('output').innerText(), '1×')
  assert.equal(await transGroup.locator('label.slider', { hasText: 'Flight' }).locator('output').innerText(), '1×')
  assert.equal(await transGroup.locator('label.slider', { hasText: 'Solidify' }).locator('output').innerText(), '1×')
  // Zoom in, slow dissolve (0.25x), switch knot -> camera smoothly interpolates back to 100% with zero GL/console errors
  await dissolveInput.fill('-2')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await page.getByRole('button', { name: 'Zoom in' }).click()
  assert.notEqual(await page.locator('.zoom button').nth(1).innerText(), '100%')
  await page.locator('#tab0').click()
  const knot41Slow = await prepareSidebarKnotSearch(page, '4_1')
  await verifyTransitionCycle(
    page,
    () => knot41Slow.click(),
    { expectedReason: 'knot-switch', expectedMetrics: ['3', '4', '1', '1'], timeout: 20000 },
  )
  await clearSidebarSearch(page)
  await page.waitForFunction(() => document.querySelectorAll('.zoom button')[1]?.textContent === '100%', undefined, { timeout: 5000 })

  await page.locator('#tab2').click()
  await resetTransBtn.click()
  await page.locator('#tab0').click()

  // 1c. Knot Switch via left KnotSidebar (5_1 and 6_1)
  const knot51Cycle = await prepareSidebarKnotSearch(page, '5_1')
  await verifyTransitionCycle(
    page,
    () => knot51Cycle.click(),
    { expectedReason: 'knot-switch', expectedMetrics: ['2', '5', '1', '2'], checkPixels: true },
  )
  await clearSidebarSearch(page)

  const knot61Cycle = await prepareSidebarKnotSearch(page, '6_1')
  await verifyTransitionCycle(
    page,
    () => knot61Cycle.click(),
    { expectedReason: 'knot-switch', expectedMetrics: ['4', '7', '1', '2'], checkPixels: true },
  )
  await clearSidebarSearch(page)

  // 2. R3 (Braid edit + 9_35 band reduction) + BandsearchRecord JSON export (MathPanel & Export modal)
  const braidInput = page.locator('input[aria-label="Braid word"]')
  await verifyTransitionCycle(
    page,
    () => braidInput.fill('AABaBBCbbDcBDC'),
    { expectedReason: 'braid-edit', expectedMetrics: ['5', '14', '1', '5'] },
  )

  await verifyTransitionCycle(
    page,
    () => page.getByRole('button', { name: 'Fewer bands' }).click(),
    { expectedReason: 'reduction-toggle' },
  )
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    const katex = document.querySelector('aside.panel .group .katex')
    const katexText = (katex?.textContent ?? '').replace(/\s+/g, '')
    return dds[0] === '5' && dds[3] === '1' && document.body.innerText.includes('14 → 6 bands') && katexText.includes('g(Σ)=1')
  })

  // MathPanel bandsearch JSON export
  await page.locator('#tab3').click()
  await page.waitForSelector('.panel-body summary')
  const mathText = await page.locator('.panel-body').innerText()
  assert.ok(mathText.includes('5 / 6'), 'MathPanel shows 5 / 6 disks / bands')
  await page.locator('.panel-body details summary', { hasText: 'Band word & moves' }).click()
  const [dl1] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Save moves/ }).click(),
  ])
  const rec1 = JSON.parse(await readDownloadText(dl1))
  assert.equal(rec1.version, 1)
  assert.equal(rec1.knotId, '9_35')
  assert.deepEqual(rec1.before, { disks: 5, bandCount: 14, chi: -9, parts: 1, components: 1, genus: 5 })
  assert.deepEqual(rec1.after, { disks: 5, bandCount: 6, chi: -1, parts: 1, components: 1, genus: 1 })
  assert.equal(rec1.invariantsVerified, true)
  assert.ok(Array.isArray(rec1.steps) && rec1.steps.length > 0)

  // Export modal bandsearch JSON export
  await page.getByRole('button', { name: 'Export' }).click()
  await page.waitForSelector('dialog[open]')
  await page.locator('dialog[open] select').selectOption('moves')
  const [dl2] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('dialog[open]').getByRole('button', { name: 'Save' }).click(),
  ])
  const rec2 = JSON.parse(await readDownloadText(dl2))
  assert.equal(rec2.version, 1)
  assert.equal(rec2.after.bandCount, 6)
  assert.equal(rec2.after.genus, 1)

  // Toggle Original back on 9_35 to confirm reverse reduction-toggle transition
  await page.locator('#tab0').click()
  await verifyTransitionCycle(
    page,
    () => page.getByRole('button', { name: 'Original' }).click(),
    { expectedReason: 'reduction-toggle', expectedMetrics: ['5', '14', '1', '5'] },
  )

  // 3. R3: Interactive crossing flip in Diagram
  await braidInput.fill('AAA')
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return dds.join(',') === '2,3,1,1'
  })
  await waitForIdle(page)
  const firstPicker = page.locator('.diagram .pickers button').first()
  assert.equal(await firstPicker.innerText(), 'A')
  await verifyTransitionCycle(
    page,
    () => firstPicker.click(),
    { expectedReason: 'braid-edit' },
  )
  await page.waitForFunction(() => {
    const input = document.querySelector('input[aria-label="Braid word"]')
    return input && input.value === 'aAA'
  })

  // 4. Extreme inputs, rapid edits, and inline invalid input error (no .blocker)
  for (const [word, expectedMetrics] of [
    ['', ['1', '0', '1', '0']],
    ['Aa', ['2', '2', '2', '0']],
    ['4:', ['4', '0', '4', '0']],
    ['AA', ['2', '2', '2', '0']],
    ['A2B3', ['3', '5', '1', '0']],
  ]) {
    await braidInput.fill(word)
    await page.waitForFunction(
      (exp) => {
        const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
        const canvasOk = !!document.querySelector('.viewport:not(.waiting) canvas')
        return canvasOk && exp.every((v, idx) => dds[idx] === v)
      },
      expectedMetrics,
    )
    await waitForIdle(page)
  }

  // Long word: 1,000 crossings
  await braidInput.fill('A'.repeat(1000))
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return !!document.querySelector('.viewport:not(.waiting) canvas') && dds[0] === '2' && dds[1] === '1000'
  }, { timeout: 15000 })
  await waitForIdle(page)

  // Rapid consecutive edits without waiting for transitions to finish
  for (const w of ['A', 'AB', 'ABa', 'ABaB', 'AbAb']) {
    await braidInput.fill(w)
  }
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return !!document.querySelector('.viewport:not(.waiting) canvas') && dds.join(',') === '3,4,1,1'
  })
  await waitForIdle(page)

  // Invalid mixed-parity input: inline #braid-error, NO .blocker over canvas, zero deadlock
  await braidInput.fill('A2A')
  await page.waitForSelector('#braid-error', { timeout: 5000 })
  assert.equal(await page.locator('.stage .blocker').count(), 0, 'Syntax/semantic braid error must not place .blocker over canvas')
  assert.equal((await getTransition(page)).state, 'idle', 'Invalid braid must not leave transition stuck in dissolving')
  await page.getByRole('button', { name: 'Load figure eight' }).click()
  await page.waitForFunction(() => !document.querySelector('#braid-error'))
  await waitForIdle(page)
  assert.deepEqual(await getMetrics(page), ['3', '4', '1', '1'])

  // 5. WebGL context loss -> CPU fallback transition -> PNG export fallback -> restoreContext() -> WebGL 2 recovery & transition
  if (footBackend === 'WebGL 2') {
    expectContextLoss = true
    await page.evaluate(() => {
      window.__loseExt = window.__capturedGL.getExtension('WEBGL_lose_context')
      if (!window.__loseExt) throw new Error('WEBGL_lose_context unavailable')
      window.__loseExt.loseContext()
    })
    await page.waitForFunction(() => {
      const foot = document.querySelector('.panel-foot > span')?.textContent
      const tel = document.querySelector('.telemetry')?.textContent ?? ''
      return foot === 'CPU' && tel.includes('Context lost: 1') && !!document.querySelector('.viewport:not(.waiting) canvas')
    })

    // Switch knot in CPU fallback mode and verify transition lifecycle + settle to idle
    const knot51Cpu = await prepareSidebarKnotSearch(page, '5_1')
    await verifyTransitionCycle(
      page,
      () => knot51Cpu.click(),
      { expectedReason: 'knot-switch', expectedMetrics: ['2', '5', '1', '2'] },
    )
    await clearSidebarSearch(page)

    // Image export while WebGL context is lost must fall back to CPU software rasterizer
    await page.getByRole('button', { name: 'Export' }).click()
    await page.waitForSelector('dialog[open]')
    const [pngDl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('dialog[open]').getByRole('button', { name: 'Save' }).click(),
    ])
    const pngBytes = await readDownloadBytes(pngDl)
    assert.ok(pngBytes.length > 1000, 'Fallback PNG export produced valid image bytes')
    assert.deepEqual([...pngBytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'Valid PNG header')

    await page.evaluate(() => window.__loseExt.restoreContext())
    await page.waitForFunction(() => {
      const foot = document.querySelector('.panel-foot > span')?.textContent
      return foot === 'WebGL 2' && !!document.querySelector('.viewport:not(.waiting) canvas')
    })
    expectContextLoss = false

    // Subsequent transition after WebGL 2 recovery must work cleanly
    const knot41Recovery = await prepareSidebarKnotSearch(page, '4_1')
    await verifyTransitionCycle(
      page,
      () => knot41Recovery.click(),
      { expectedReason: 'knot-switch', expectedMetrics: ['3', '4', '1', '1'] },
    )
    await clearSidebarSearch(page)
  }

  // 5b. prefers-reduced-motion: reduce -> instant settle to idle without prolonged flight
  const knot51Reduced = await prepareSidebarKnotSearch(page, '5_1')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const seqBeforeReduced = (await getTransition(page)).seq
  await page.evaluate(() => {
    const vp = document.querySelector('.viewport')
    window.__reducedSawFlight = false
    window.__reducedObserver = new MutationObserver(() => {
      const st = vp.dataset.transitionState
      if (st === 'dissolving' || st === 'morphing') window.__reducedSawFlight = true
    })
    window.__reducedObserver.observe(vp, {
      attributes: true,
      attributeFilter: ['data-transition-state'],
    })
  })

  await knot51Reduced.click()
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return dds.join(',') === '2,5,1,2'
  }, undefined, { timeout: 2000 })
  await waitForIdle(page, 1000)
  await clearSidebarSearch(page)

  await braidInput.fill('AAA')
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return dds.join(',') === '2,3,1,1'
  }, undefined, { timeout: 2000 })
  await waitForIdle(page, 1000)

  const reducedSawFlight = await page.evaluate(() => {
    window.__reducedObserver?.disconnect()
    delete window.__reducedObserver
    return window.__reducedSawFlight
  })
  assert.equal(reducedSawFlight, false, 'prefers-reduced-motion: reduce must settle instantaneously without particle flight')
  assert.deepEqual(await getTransition(page), { state: 'idle', reason: 'none', mode: 'global', seq: seqBeforeReduced })
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  // 5c. v0.4.2 E2E: Version badge, right-panel removal, TitleBar, KnotSidebar, KnotInfo, OrientationGizmo, and Drag-to-Resize
  await page.setViewportSize({ width: 1200, height: 800 })
  await page.waitForTimeout(250)

  // R5: Help modal displays Isotopia v0.4.2 (and never v0.4.1 / v0.4.0)
  await page.getByRole('button', { name: 'Help' }).click()
  await page.waitForSelector('dialog[open]')
  const helpText = await page.locator('dialog[open]').innerText()
  assert.ok(helpText.includes('v0.4.2'), `Help modal must render v0.4.2, got: ${helpText}`)
  assert.equal(helpText.includes('v0.4.1'), false, 'Help modal must not contain stale v0.4.1')
  assert.equal(helpText.includes('v0.4.0'), false, 'Help modal must not contain stale v0.4.0')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('dialog[open]'))

  // R2: Right-side knot selection is completely removed; Tab 0 retains Braid word, Construction, and Torus knot or link T(p, q) in order
  await page.locator('#tab0').click()
  assert.equal(await page.locator('.examples').count(), 0, 'Right panel must have zero .examples containers')
  assert.equal(await page.locator('aside.panel').getByRole('button', { name: /Table|结表/ }).count(), 0)
  assert.equal(await page.locator('aside.panel').getByRole('heading', { name: /Examples|常用结与链环/ }).count(), 0)
  const panelText = await page.locator('aside.panel').innerText()
  assert.equal(/Table\s*·\s*249|Examples|常用结与链环|结表/.test(panelText), false, 'Right panel must not contain knot selection UI')
  const tab0GroupHeadings = await page.locator('aside.panel .group .group-heading h3').allInnerTexts()
  assert.deepEqual(tab0GroupHeadings, ['Braid word', 'Construction'])
  const torusSummaryText = await page.locator('aside.panel details.torus summary').innerText()
  assert.ok(torusSummaryText.includes('Torus knot or link'), `Expected Torus knot or link, got: ${torusSummaryText}`)
  const torusKatexText = (await page.locator('aside.panel details.torus summary .katex').textContent())?.replace(/\s+/g, '') ?? ''
  assert.ok(torusKatexText.includes('T(p,q)'), `Expected KaTeX T(p, q), got: ${torusKatexText}`)
  const sectionOrder = await page.locator('aside.panel .panel-body > *').evaluateAll((els) =>
    els.map((el) => el.tagName.toLowerCase() + (el.className ? '.' + el.className.split(' ').join('.') : '')),
  )
  assert.deepEqual(sectionOrder, ['section.group', 'section.group', 'details.torus'])

  // R1: TitleBar drag region, sidebar toggle, no desktop win-controls in Web mode, zero overflow with both sidebars open at 1200x800
  assert.equal(await page.locator('.titlebar [data-drag-region="true"]').count(), 1)
  assert.equal(await page.locator('.win-controls').count(), 0, 'Web mode must omit OS window controls')
  const sidebarToggle = page.locator('button.sidebar-toggle')
  assert.equal(await sidebarToggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await page.locator('main').getAttribute('data-sidebar'), 'true')
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
    false,
    '1200x800 dual-sidebar: no horizontal overflow',
  )

  // R1: Esc focus mode hides chrome in Web mode and restores cleanly
  await page.locator('.viewport').click({ position: { x: 120, y: 120 } })
  await page.keyboard.press('Escape')
  await page.waitForSelector('.app.focus')
  assert.equal(await page.locator('.titlebar').isVisible(), false, 'Esc focus mode hides TitleBar in Web mode')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.app.focus'))
  assert.equal(await page.locator('.titlebar').isVisible(), true)

  // R3: OrientationGizmo remains visible at 1200x800 with both sidebars open; non-plastic SVG structure, hover, click-align, and direct drag work
  const gizmo = page.locator('.gizmo')
  assert.equal(await gizmo.isVisible(), true, 'OrientationGizmo must remain visible at 1200x800 with both sidebars open')
  const gizmoBox = await gizmo.boundingBox()
  assert.ok(gizmoBox && gizmoBox.width >= 60 && gizmoBox.height >= 60, 'OrientationGizmo has non-zero bounding box')
  assert.equal(await gizmo.locator('svg radialGradient').count(), 0, 'Gizmo must not use plastic radialGradient')
  assert.equal(await gizmo.locator('svg [stroke-dasharray]').count(), 0, 'Gizmo must not use stroke-dasharray stems')
  assert.equal(await gizmo.locator('svg linearGradient').count(), 3, 'Gizmo must use 3 anodized linearGradients')
  assert.equal(await gizmo.locator('svg .gizmo-backdrop').count(), 1)
  assert.equal(await gizmo.locator('svg .gizmo-reticle').count(), 1)
  assert.equal(await gizmo.locator('svg .gizmo-hub').count(), 1)

  // Hover +X button and verify hover feedback
  const posXBtn = gizmo.locator('button[data-axis="+X"]')
  const posXBox = await posXBtn.boundingBox()
  assert.ok(posXBox, '+X axis button must have bounding box')
  await page.mouse.move(posXBox.x + posXBox.width / 2, posXBox.y + posXBox.height / 2)
  await page.waitForFunction(() => document.querySelector('.gizmo')?.getAttribute('data-hovered-axis') === '+X')
  assert.ok(await gizmo.locator('.gizmo-hint').isVisible(), 'Hovering +X shows axis hint')

  // Helper to read SVG circle center (cx, cy) for a projected gizmo node
  const getGizmoNodeCenter = async (code) =>
    gizmo.locator(`g[data-gizmo-node="${code}"] circle`).first().evaluate((el) => ({
      cx: Number(el.getAttribute('cx')),
      cy: Number(el.getAttribute('cy')),
    }))

  // Click +X, -Y, +Z and verify smooth alignment + canvas pixels change + node centers at (48, 48)
  for (const [axisCode] of [['+X'], ['-Y'], ['+Z']]) {
    const beforeShot = await page.locator('.viewport canvas').screenshot()
    await gizmo.locator(`button[data-axis="${axisCode}"]`).click()
    await page.waitForFunction(
      (code) => {
        const c = document.querySelector(`.gizmo g[data-gizmo-node="${code}"] circle`)
        if (!c) return false
        const cx = Number(c.getAttribute('cx'))
        const cy = Number(c.getAttribute('cy'))
        return Math.hypot(cx - 48, cy - 48) < 1.5
      },
      axisCode,
      { timeout: 5000 },
    )
    const afterShot = await page.locator('.viewport canvas').screenshot()
    assert.notEqual(Buffer.compare(beforeShot, afterShot), 0, `Clicking ${axisCode} must change viewport render`)
  }

  // Direct pointer drag on OrientationGizmo rotates both the knot camera and gizmo axes in real time
  const beforeDragShot = await page.locator('.viewport canvas').screenshot()
  const zBeforeDrag = await getGizmoNodeCenter('+Z')
  const gx = gizmoBox.x + gizmoBox.width / 2
  const gy = gizmoBox.y + gizmoBox.height / 2
  await page.mouse.move(gx, gy)
  await page.mouse.down()
  await page.mouse.move(gx + 34, gy - 24, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(120)
  const zAfterDrag = await getGizmoNodeCenter('+Z')
  assert.ok(
    Math.hypot(zAfterDrag.cx - zBeforeDrag.cx, zAfterDrag.cy - zBeforeDrag.cy) > 5,
    'Dragging gizmo must update projected gizmo axis positions',
  )
  const afterDragShot = await page.locator('.viewport canvas').screenshot()
  assert.notEqual(Buffer.compare(beforeDragShot, afterDragShot), 0, 'Dragging gizmo must rotate main viewport camera')

  // R2: Sidebar collapse/expand, multi-faceted filters, link badge, favorites + custom group + reload persistence
  await sidebarToggle.click()
  assert.equal(await sidebarToggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await page.locator('main').getAttribute('data-sidebar'), 'false')
  await sidebarToggle.click()
  assert.equal(await sidebarToggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await page.locator('main').getAttribute('data-sidebar'), 'true')

  const sidebar = page.locator('.knot-sidebar')
  const sidebarSearch = sidebar.locator('input[type="search"]')

  // Multi-faceted filter combination: 9_35 (9 crossings, genus 1, alternating)
  await sidebarSearch.fill('9_35')
  await sidebar.getByLabel('Filter by crossings').selectOption('9')
  await sidebar.getByLabel('Filter by genus').selectOption('1')
  await sidebar.getByLabel('Filter by topology').selectOption('alternating')
  await page.waitForFunction(() => document.querySelector('.knot-count')?.textContent === '1/259')
  await sidebar.locator('.knot-item-select').first().click()
  await waitForIdle(page)
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return dds.join(',') === '5,14,1,5'
  })
  assert.equal(await sidebar.locator('.knot-source-badge').getAttribute('data-source'), 'offline-fallback')
  assert.equal(await sidebar.getByRole('button', { name: /Sync KnotInfo/ }).isEnabled(), true)
  assert.equal(await sidebar.getByRole('button', { name: /Open on KnotInfo/ }).isEnabled(), true)

  // Reset filters and check Local / Link entry for Two rings
  await sidebar.locator('.knot-filter-reset').click()
  await page.waitForFunction(() => document.querySelector('.knot-count')?.textContent === '259/259')
  await sidebarSearch.fill('Two rings')
  await sidebar.locator('.knot-item-select').first().click()
  await waitForIdle(page)
  assert.equal(await sidebar.locator('.knot-source-badge').getAttribute('data-source'), 'local')
  assert.equal(await sidebar.getByRole('button', { name: /Sync KnotInfo/ }).isDisabled(), true)
  assert.equal(await sidebar.getByRole('button', { name: /Open on KnotInfo/ }).isDisabled(), true)

  // Select Trefoil (3_1), star it, create custom group "E2E Tour", assign 3_1
  await sidebar.locator('button[aria-label="Clear search"]').click()
  await sidebarSearch.fill('3_1')
  await sidebar.locator('.knot-item-select').first().click()
  await waitForIdle(page)
  await sidebar.locator('.knot-sidebar-head-actions button[aria-pressed]').click()
  assert.equal(await sidebar.locator('.knot-sidebar-head-actions button[aria-pressed]').getAttribute('aria-pressed'), 'true')

  await sidebar.getByRole('button', { name: 'Manage groups' }).click()
  await sidebar.getByLabel('New group name').fill('E2E Tour')
  await sidebar.locator('.knot-group-create button[type="submit"]').click()
  await sidebar.locator('.knot-group-chip', { hasText: 'E2E Tour' }).click()
  await sidebar.locator('button[aria-label="Clear search"]').click()

  // Verify Sync KnotInfo in Web mode shows clean offline note without errors
  await sidebar.getByRole('button', { name: /Sync KnotInfo/ }).click()
  await page.waitForFunction(() =>
    (document.querySelector('.knot-info-card')?.textContent ?? '').includes('Web mode uses offline dataset'),
  )

  // Reload page and confirm favorites + custom group persist
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('.viewport:not(.waiting) canvas', { timeout: 10000 })
  await waitForIdle(page)
  assert.equal(
    await page.locator('.knot-sidebar .knot-sidebar-head-actions button[aria-pressed]').getAttribute('aria-pressed'),
    'true',
    'Starred knot favorite must persist across page reload',
  )
  await page.locator('.knot-sidebar').getByLabel('Collection or group').selectOption('favorites')
  await page.waitForFunction(() => document.querySelector('.knot-count')?.textContent === '1/259')
  const groupVal = await page.locator('.knot-sidebar').getByLabel('Collection or group').evaluate((sel) => {
    const opt = [...sel.options].find((o) => o.textContent?.includes('E2E Tour'))
    return opt ? opt.value : ''
  })
  assert.ok(groupVal.startsWith('group:'), 'Custom group E2E Tour must persist across page reload')
  await page.locator('.knot-sidebar').getByLabel('Collection or group').selectOption(groupVal)
  await page.waitForFunction(() => document.querySelector('.knot-count')?.textContent === '1/259')
  await page.locator('.knot-sidebar').getByLabel('Collection or group').selectOption('all')

  // 6. Desktop (1400x900) and Mobile (390x844) responsive checks + mobile drawer + temp screenshots
  for (const [label, vp] of [
    ['desktop', { width: 1400, height: 900 }],
    ['mobile', { width: 390, height: 844 }],
  ]) {
    await page.setViewportSize(vp)
    await page.waitForTimeout(250)
    assert.ok(await page.getByRole('button', { name: 'Undo' }).isVisible(), `${label}: Undo visible`)
    assert.ok(await page.getByRole('button', { name: 'Redo' }).isVisible(), `${label}: Redo visible`)
    const box = await page.locator('.viewport canvas').boundingBox()
    assert.ok(box && box.width > 50 && box.height > 50, `${label}: canvas has non-zero bounding box`)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    assert.equal(overflow, false, `${label}: no horizontal page overflow`)
    if (label === 'mobile') {
      // Mobile sidebar starts collapsed; opening drawer stays within viewport with zero overflow
      assert.equal(await page.locator('.knot-sidebar').getAttribute('data-open'), 'false')
      await page.locator('button.sidebar-toggle').click()
      await page.waitForTimeout(260)
      assert.equal(await page.locator('.knot-sidebar').getAttribute('data-open'), 'true')
      const drawerBox = await page.locator('.knot-sidebar').boundingBox()
      assert.ok(drawerBox && drawerBox.width <= 390 * 0.86 + 1, 'Mobile drawer fits within 86vw')
      const drawerOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
      assert.equal(drawerOverflow, false, 'Mobile drawer open: no horizontal page overflow')
      await page.locator('button.knot-sidebar-close').click()
      await page.waitForTimeout(260)
      assert.equal(await page.locator('.knot-sidebar').getAttribute('data-open'), 'false')
    }
    const shot = path.join(os.tmpdir(), `isotopia-${label}-${Date.now()}.png`)
    tempFiles.push(shot)
    await page.screenshot({ path: shot, fullPage: label === 'mobile' })
    assert.ok(statSync(shot).size > 1000, `${label}: screenshot non-empty`)
  }

  // 6b. R1: Left Sidebar bottom-left clipping & void checks on dense knot 8_21 across standard, tall, compact, short, and mobile drawer viewports
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.waitForTimeout(250)
  const knot821Item = await prepareSidebarKnotSearch(page, '8_21')
  await knot821Item.click()
  await waitForIdle(page)
  await clearSidebarSearch(page)

  // Verify English dense metadata, KaTeX Δ(t)/V(t), strict "Sync"/"Open" labels, then Chinese labels too
  const card = page.locator('.knot-info-card')
  await card.locator('.knot-info-poly .katex').first().waitFor()
  const enCardText = await card.innerText()
  for (const token of ['Crossings', 'Determinant']) {
    assert.ok(enCardText.includes(token), `8_21 English card must include "${token}"`)
  }
  assert.equal(await card.locator('.math-fallback').count(), 0, '8_21 English card must have zero .math-fallback')
  const enPolyText = (await card.locator('.knot-info-polys').textContent())?.replace(/\s+/g, '') ?? ''
  assert.ok(enPolyText.includes('Δ(t)') && enPolyText.includes('V(t)'), `8_21 English polys must render Δ(t) and V(t) via KaTeX, got: ${enPolyText}`)
  assert.deepEqual(await card.locator('.knot-info-actions button .knot-action-label').allInnerTexts(), ['Sync', 'Open'])

  await page.getByRole('button', { name: '简体中文' }).click()
  const zhCardText = await card.innerText()
  for (const token of ['交叉数', '行列式']) {
    assert.ok(zhCardText.includes(token), `8_21 Chinese card must include "${token}"`)
  }
  assert.deepEqual(await card.locator('.knot-info-actions button .knot-action-label').allInnerTexts(), ['同步', '打开'])
  await page.getByRole('button', { name: 'English' }).click()

  const measureSidebarLayout = () =>
    page.evaluate(() => {
      const sb = document.querySelector('.knot-sidebar')
      const c = document.querySelector('.knot-info-card')
      const openBtn = [...document.querySelectorAll('.knot-info-actions button')].at(-1)
      const sbRect = sb.getBoundingClientRect()
      const cRect = c.getBoundingClientRect()
      const btnRect = openBtn ? openBtn.getBoundingClientRect() : null
      const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      return {
        rootFontSize,
        sidebarHeight: sbRect.height,
        sidebarBottom: sbRect.bottom,
        sidebarScrollHeight: sb.scrollHeight,
        sidebarClientHeight: sb.clientHeight,
        cardHeight: cRect.height,
        cardBottom: cRect.bottom,
        cardScrollHeight: c.scrollHeight,
        cardClientHeight: c.clientHeight,
        btnBottom: btnRect ? btnRect.bottom : null,
      }
    })

  // Standard (1280x800) and tall (1440x1000): zero clipping + zero dark void + non-scrolling sidebar
  for (const vp of [{ width: 1280, height: 800 }, { width: 1440, height: 1000 }]) {
    await page.setViewportSize(vp)
    await page.waitForTimeout(200)
    const m = await measureSidebarLayout()
    assert.ok(
      m.cardScrollHeight <= m.cardClientHeight + 1,
      `${vp.width}x${vp.height}: .knot-info-card must not clip (scrollHeight=${m.cardScrollHeight}, clientHeight=${m.cardClientHeight})`,
    )
    assert.ok(
      Math.abs(m.cardBottom - m.sidebarBottom) <= 1,
      `${vp.width}x${vp.height}: .knot-info-card bottom must be flush with .knot-sidebar (diff=${Math.abs(m.cardBottom - m.sidebarBottom)})`,
    )
    assert.ok(
      m.sidebarScrollHeight <= m.sidebarClientHeight + 1,
      `${vp.width}x${vp.height}: .knot-sidebar must not overflow vertically (scroll=${m.sidebarScrollHeight}, client=${m.sidebarClientHeight})`,
    )
    assert.ok(m.btnBottom !== null && m.btnBottom <= m.cardBottom + 1, `${vp.width}x${vp.height}: action buttons visible inside card`)
  }

  // Compact & short desktop heights (1280x600 and 1280x450): card >= 8.5rem (119px at 14px root rem), no dead void underneath, all metadata reachable
  for (const vp of [{ width: 1280, height: 600 }, { width: 1280, height: 450 }]) {
    await page.setViewportSize(vp)
    await page.waitForTimeout(200)
    const m = await measureSidebarLayout()
    const minCardPx = m.rootFontSize * 8.5
    assert.ok(m.cardHeight >= minCardPx - 0.5, `${vp.width}x${vp.height}: .knot-info-card height (${m.cardHeight}) must stay >= 8.5rem (${minCardPx}px)`)
    const flushOrScrollable = Math.abs(m.cardBottom - m.sidebarBottom) <= 1 || m.sidebarScrollHeight > m.sidebarClientHeight + 1
    assert.equal(flushOrScrollable, true, `${vp.width}x${vp.height}: must have zero mid-line dead void underneath`)
    await page.evaluate(() => {
      const sb = document.querySelector('.knot-sidebar')
      const c = document.querySelector('.knot-info-card')
      sb.scrollTop = sb.scrollHeight
      c.scrollTop = c.scrollHeight
    })
    const mScrolled = await measureSidebarLayout()
    assert.ok(
      Math.abs(mScrolled.cardBottom - mScrolled.sidebarBottom) <= 2,
      `${vp.width}x${vp.height}: scrolled card bottom must reach sidebar bottom (diff=${Math.abs(mScrolled.cardBottom - mScrolled.sidebarBottom)})`,
    )
    assert.ok(
      mScrolled.btnBottom !== null && mScrolled.btnBottom <= mScrolled.sidebarBottom + 2,
      `${vp.width}x${vp.height}: Open on KnotInfo button must be reachable after scroll`,
    )
  }

  // Mobile drawer (390x844) with 8_21 selected: zero clipping + zero void
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(250)
  await page.locator('button.sidebar-toggle').click()
  await page.waitForTimeout(280)
  const mMob = await measureSidebarLayout()
  assert.ok(mMob.cardScrollHeight <= mMob.cardClientHeight + 1, `390x844 mobile drawer: card must not clip (scroll=${mMob.cardScrollHeight}, client=${mMob.cardClientHeight})`)
  assert.ok(Math.abs(mMob.cardBottom - mMob.sidebarBottom) <= 1, `390x844 mobile drawer: card bottom must be flush with sidebar bottom`)
  assert.ok(mMob.sidebarScrollHeight <= mMob.sidebarClientHeight + 1, `390x844 mobile drawer: sidebar must not overflow`)
  await page.locator('button.knot-sidebar-close').click()
  await page.waitForTimeout(260)

  // 6c. R4: Left Sidebar Drag-to-Resize, Clamping, Collapse/Expand Hysteresis, Timing, Persistence, & Visibility
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.waitForTimeout(250)
  await ensureDesktopSidebarOpen(page)

  const measureButtonToggle = async (targetOpen) => {
    const res = await page.evaluate((openTarget) => {
      const main = document.querySelector('main')
      const btn = document.querySelector('button.sidebar-toggle')
      return new Promise((resolve) => {
        let tStart = 0
        const tTrigger = performance.now()
        const onStart = (e) => {
          if (e.target === main && e.propertyName === 'grid-template-columns') tStart = performance.now()
        }
        const onEnd = (e) => {
          if (e.target === main && e.propertyName === 'grid-template-columns') {
            main.removeEventListener('transitionstart', onStart)
            main.removeEventListener('transitionend', onEnd)
            const tEnd = performance.now()
            resolve({
              open: main.getAttribute('data-sidebar'),
              mode: main.getAttribute('data-sidebar-transition'),
              cssDur: getComputedStyle(main).transitionDuration,
              wallMs: tEnd - tTrigger,
              runMs: tStart ? tEnd - tStart : tEnd - tTrigger,
            })
          }
        }
        main.addEventListener('transitionstart', onStart)
        main.addEventListener('transitionend', onEnd)
        btn.click()
        setTimeout(() => {
          if (main.getAttribute('data-sidebar') === String(openTarget)) {
            main.removeEventListener('transitionstart', onStart)
            main.removeEventListener('transitionend', onEnd)
            resolve({
              open: main.getAttribute('data-sidebar'),
              mode: main.getAttribute('data-sidebar-transition'),
              cssDur: getComputedStyle(main).transitionDuration,
              wallMs: -1,
              runMs: -1,
            })
          }
        }, 1200)
      })
    }, targetOpen)
    return res
  }

  const btnCollapseTiming = await measureButtonToggle(false)
  assert.equal(btnCollapseTiming.open, 'false')
  assert.equal(btnCollapseTiming.mode, 'button')
  assert.equal(btnCollapseTiming.cssDur, '0.24s')
  assert.ok(btnCollapseTiming.runMs >= 160, `Button collapse duration expected ~240ms, got ${btnCollapseTiming.runMs.toFixed(1)}ms`)

  const btnExpandTiming = await measureButtonToggle(true)
  assert.equal(btnExpandTiming.open, 'true')
  assert.equal(btnExpandTiming.mode, 'button')
  assert.equal(btnExpandTiming.cssDur, '0.24s')
  assert.ok(btnExpandTiming.runMs >= 160, `Button expand duration expected ~240ms, got ${btnExpandTiming.runMs.toFixed(1)}ms`)

  const getMainAndSidebarMetrics = () =>
    page.evaluate(() => {
      const main = document.querySelector('main')
      const sb = document.querySelector('.knot-sidebar')
      return {
        mainLeft: main.getBoundingClientRect().left,
        sidebarWidth: sb.getBoundingClientRect().width,
        open: main.getAttribute('data-sidebar'),
        mode: main.getAttribute('data-sidebar-transition'),
        cssDur: getComputedStyle(main).transitionDuration,
      }
    })

  // Arm transitionend listener in-page to measure drag collapse/expand wall-clock durations accurately
  const armDragTransitionProbe = () =>
    page.evaluate(() => {
      const main = document.querySelector('main')
      window.__dragProbe = null
      const onStart = (e) => {
        if (e.target === main && e.propertyName === 'grid-template-columns' && !window.__dragProbe?.tStart) {
          window.__dragProbe = {
            ...(window.__dragProbe ?? {}),
            tStart: performance.now(),
            cssDur: getComputedStyle(main).transitionDuration,
            mode: main.getAttribute('data-sidebar-transition'),
          }
        }
      }
      const onEnd = (e) => {
        if (e.target === main && e.propertyName === 'grid-template-columns') {
          main.removeEventListener('transitionstart', onStart)
          main.removeEventListener('transitionend', onEnd)
          const tEnd = performance.now()
          const p = window.__dragProbe ?? {}
          window.__dragProbe = {
            ...p,
            tEnd,
            runMs: p.tStart ? tEnd - p.tStart : 0,
            done: true,
          }
        }
      }
      main.addEventListener('transitionstart', onStart)
      main.addEventListener('transitionend', onEnd)
    })

  const resizer = page.locator('.sidebar-resizer')
  const resizerBox = await resizer.boundingBox()
  assert.ok(resizerBox && resizerBox.width >= 8, '.sidebar-resizer must have 9px hit target')
  const initialState = await getMainAndSidebarMetrics()
  const baseWidth = Math.round(initialState.sidebarWidth)
  assert.equal(baseWidth, 280)

  // Off-center grab inside 9px handle (left edge + 1.5px) to verify zero grabOffset jump
  const grabX = resizerBox.x + 1.5
  const grabY = resizerBox.y + resizerBox.height / 2
  await page.mouse.move(grabX, grabY)
  await page.mouse.down()

  // 1:1 lag-free tracking in normal range [220..maxWidth]
  await page.mouse.move(grabX + 60, grabY, { steps: 4 })
  let mDrag = await getMainAndSidebarMetrics()
  assert.equal(mDrag.open, 'true')
  assert.equal(mDrag.cssDur, '0s', 'Active normal-range drag must use 0s transitionDuration')
  assert.ok(Math.abs(mDrag.sidebarWidth - (baseWidth + 60)) <= 1.5, `Expected 1:1 tracking width ${baseWidth + 60}, got ${mDrag.sidebarWidth}`)

  await page.mouse.move(grabX - 20, grabY, { steps: 4 })
  mDrag = await getMainAndSidebarMetrics()
  assert.ok(Math.abs(mDrag.sidebarWidth - (baseWidth - 20)) <= 1.5, `Expected 1:1 tracking width ${baseWidth - 20}, got ${mDrag.sidebarWidth}`)

  // Drag inward to [110..220) -> clamps and holds at 220px without collapsing
  await page.mouse.move(initialState.mainLeft + 160, grabY, { steps: 5 })
  mDrag = await getMainAndSidebarMetrics()
  assert.equal(mDrag.open, 'true', 'Inward drag to 160px must hold expanded at minWidth 220px')
  assert.ok(Math.abs(mDrag.sidebarWidth - 220) <= 1.5, `Expected clamped width 220px at 160px cursor, got ${mDrag.sidebarWidth}`)

  // Continue inward past < 110px -> triggers drag collapse (90ms)
  await armDragTransitionProbe()
  await page.mouse.move(initialState.mainLeft + 60, grabY)
  mDrag = await getMainAndSidebarMetrics()
  assert.equal(mDrag.open, 'false', 'Dragging past < 110px must collapse sidebar')
  await page.waitForFunction(() => window.__dragProbe?.done === true, undefined, { timeout: 2000 })
  const dragCollapseProbe = await page.evaluate(() => window.__dragProbe)
  assert.equal(dragCollapseProbe.mode, 'drag', 'Drag collapse must use drag transition mode')
  assert.equal(dragCollapseProbe.cssDur, '0.09s', 'Drag collapse must use 90ms (0.09s) transitionDuration')
  assert.ok(
    dragCollapseProbe.runMs < btnCollapseTiming.runMs * 0.65,
    `Drag collapse (${dragCollapseProbe.runMs.toFixed(1)}ms) must be noticeably faster than button collapse (${btnCollapseTiming.runMs.toFixed(1)}ms)`,
  )

  // Hysteresis while pointer remains held down: 60px -> 150px -> 215px stays collapsed
  for (const xPos of [150, 215]) {
    await page.mouse.move(initialState.mainLeft + xPos, grabY, { steps: 4 })
    mDrag = await getMainAndSidebarMetrics()
    assert.equal(mDrag.open, 'false', `Hysteresis must keep sidebar collapsed at ${xPos}px while held`)
  }

  // Crossing >= 220px while held triggers drag expand (90ms) and resumes 1:1 tracking
  await armDragTransitionProbe()
  await page.mouse.move(initialState.mainLeft + 260, grabY)
  mDrag = await getMainAndSidebarMetrics()
  assert.equal(mDrag.open, 'true', 'Crossing >= 220px while held must trigger expansion')
  await page.waitForFunction(() => window.__dragProbe?.done === true, undefined, { timeout: 2000 })
  const dragExpandProbe = await page.evaluate(() => window.__dragProbe)
  assert.equal(dragExpandProbe.mode, 'drag', 'Drag expand must use drag transition mode')
  assert.equal(dragExpandProbe.cssDur, '0.09s')
  assert.ok(
    dragExpandProbe.runMs < btnExpandTiming.runMs * 0.65,
    `Drag expand (${dragExpandProbe.runMs.toFixed(1)}ms) must be noticeably faster than button expand (${btnExpandTiming.runMs.toFixed(1)}ms)`,
  )
  console.log(
    `Sidebar transition timings: buttonCollapse=${btnCollapseTiming.runMs.toFixed(1)}ms, dragCollapse=${dragCollapseProbe.runMs.toFixed(1)}ms, buttonExpand=${btnExpandTiming.runMs.toFixed(1)}ms, dragExpand=${dragExpandProbe.runMs.toFixed(1)}ms`,
  )

  // Seamless 1:1 tracking after re-expansion (260px -> 320px)
  await page.waitForTimeout(30)
  await page.mouse.move(initialState.mainLeft + 320, grabY, { steps: 4 })
  mDrag = await getMainAndSidebarMetrics()
  assert.equal(mDrag.open, 'true')
  assert.equal(mDrag.cssDur, '0s')
  assert.ok(Math.abs(mDrag.sidebarWidth - 320) <= 1.5, `Expected 1:1 tracking at 320px after expand, got ${mDrag.sidebarWidth}`)

  // Pointer release preserves expanded width and persists across reload
  await page.mouse.up()
  await page.waitForTimeout(40)
  const storedAfterExpand = await page.evaluate(() => ({
    open: localStorage.getItem('isotopia.sidebar.v1'),
    width: Number(localStorage.getItem('isotopia.sidebar.width.v1')),
  }))
  assert.equal(storedAfterExpand.open, 'true')
  assert.ok(Math.abs(storedAfterExpand.width - 320) <= 2)

  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('.viewport:not(.waiting) canvas', { timeout: 10000 })
  await waitForIdle(page)
  const afterReloadExpanded = await getMainAndSidebarMetrics()
  assert.equal(afterReloadExpanded.open, 'true')
  assert.ok(Math.abs(afterReloadExpanded.sidebarWidth - storedAfterExpand.width) <= 1.5, 'Expanded sidebar width must persist across reload')

  // Mid-flight release during drag-collapse preserves 90ms drag timing and persists collapsed state across reload
  const resizerReloaded = await resizer.boundingBox()
  await page.mouse.move(resizerReloaded.x + resizerReloaded.width / 2, resizerReloaded.y + resizerReloaded.height / 2)
  await page.mouse.down()
  await armDragTransitionProbe()
  await page.mouse.move(afterReloadExpanded.mainLeft + 60, resizerReloaded.y + resizerReloaded.height / 2)
  await page.mouse.up()
  await page.waitForFunction(() => window.__dragProbe?.done === true, undefined, { timeout: 2000 })
  const midFlightProbe = await page.evaluate(() => window.__dragProbe)
  assert.equal(midFlightProbe.mode, 'drag', 'Mid-flight pointerup must preserve 90ms drag transition mode')
  assert.equal(midFlightProbe.cssDur, '0.09s')
  assert.ok(
    midFlightProbe.runMs < btnCollapseTiming.runMs * 0.65,
    `Mid-flight pointerup snap (${midFlightProbe.runMs.toFixed(1)}ms) must complete in ~90ms`,
  )
  await page.waitForTimeout(140)
  const settledState = await getMainAndSidebarMetrics()
  assert.equal(settledState.open, 'false')
  assert.equal(settledState.mode, 'button', 'After drag snap completes, transitionMode returns to button')

  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('.viewport:not(.waiting) canvas', { timeout: 10000 })
  await waitForIdle(page)
  assert.equal((await getMainAndSidebarMetrics()).open, 'false', 'Collapsed state must persist across reload')
  await page.locator('button.sidebar-toggle').click()
  await page.waitForFunction(
    (expectedW) => {
      const main = document.querySelector('main')
      const sb = document.querySelector('.knot-sidebar')
      return main?.getAttribute('data-sidebar') === 'true' && Math.abs(sb.getBoundingClientRect().width - expectedW) <= 1.5
    },
    storedAfterExpand.width,
    { timeout: 2000 },
  )
  const restoredExpanded = await getMainAndSidebarMetrics()
  assert.equal(restoredExpanded.open, 'true')
  assert.ok(Math.abs(restoredExpanded.sidebarWidth - storedAfterExpand.width) <= 1.5, 'Toggling open restores saved width')

  // Reset sidebar width back to default 280px for downstream tests
  await page.evaluate(() => {
    localStorage.setItem('isotopia.sidebar.width.v1', '280')
    localStorage.setItem('isotopia.sidebar.v1', 'true')
  })

  // .sidebar-resizer hidden in .focus mode and <= 850px viewport; reduced-motion yields 0s transitions
  await page.locator('.viewport').click({ position: { x: 120, y: 120 } })
  await page.keyboard.press('Escape')
  await page.waitForSelector('.app.focus')
  assert.equal(await resizer.isVisible(), false, '.sidebar-resizer must be hidden in .focus mode')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.app.focus'))

  await page.setViewportSize({ width: 800, height: 700 })
  await page.waitForTimeout(200)
  assert.equal(await resizer.isVisible(), false, '.sidebar-resizer must be hidden at <= 850px viewport')

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('main')).transitionDuration), '0s', 'prefers-reduced-motion: reduce must yield 0s transitions')
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  // 6d. Optional visual inspection screenshots (only when ISOTOPIA_SCREENSHOT_DIR is set)
  if (screenshotDir) {
    const captureClippedGizmo = async (shotPage, fileName, hoverPosX = false) => {
      const gLoc = shotPage.locator('.gizmo')
      if (hoverPosX) {
        const xBtn = gLoc.locator('button[data-axis="+X"]')
        const xb = await xBtn.boundingBox()
        await shotPage.mouse.move(xb.x + xb.width / 2, xb.y + xb.height / 2)
        await shotPage.waitForFunction(() => document.querySelector('.gizmo')?.getAttribute('data-hovered-axis') === '+X')
      } else {
        await shotPage.mouse.move(10, 10)
        await shotPage.waitForFunction(() => !document.querySelector('.gizmo')?.hasAttribute('data-hovered-axis'))
      }
      const box = await gLoc.boundingBox()
      const vp = shotPage.viewportSize()
      const padX = 28
      const padTop = 40
      const padBottom = 24
      const x = Math.max(0, box.x - padX)
      const y = Math.max(0, box.y - padTop)
      const width = Math.min(vp.width - x, box.width + padX * 2)
      const height = Math.min(vp.height - y, box.height + padTop + padBottom)
      await saveNamedScreenshot(shotPage, fileName, { clip: { x, y, width, height } })
    }

    // Dark-mode context (2x DPR) for R3 Gizmo & R1 8_21 left sidebar screenshots
    const darkCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      colorScheme: 'dark',
    })
    try {
      const darkPage = await darkCtx.newPage()
      darkPage.on('pageerror', (err) => pageErrors.push(err.message))
      darkPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text())
      })
      await darkPage.addInitScript(() => {
        try {
          localStorage.setItem('isotopia.lang', 'en')
          localStorage.setItem('isotopia.sidebar.v1', 'true')
          localStorage.setItem('isotopia.sidebar.width.v1', '280')
        } catch {}
      })
      await darkPage.goto(baseUrl, { waitUntil: 'networkidle' })
      await darkPage.waitForSelector('.viewport:not(.waiting) canvas', { timeout: 10000 })
      await waitForIdle(darkPage)

      // Set dark canvas ground (#131a18) via Display -> Canvas paint control
      await darkPage.locator('#tab2').click()
      await darkPage.locator('.paints label', { hasText: 'Canvas' }).locator('input[type="color"]').fill('#131a18')
      await darkPage.locator('#tab0').click()

      // Select 8_21 in left sidebar
      const dark821 = await prepareSidebarKnotSearch(darkPage, '8_21')
      await dark821.click()
      await waitForIdle(darkPage)
      await clearSidebarSearch(darkPage)

      // R3 Dark Gizmo: studio + high-res cropped resting & hovered
      await saveNamedScreenshot(darkPage, 'gizmo-dark-studio.png')
      await captureClippedGizmo(darkPage, 'gizmo-dark-resting.png', false)
      await captureClippedGizmo(darkPage, 'gizmo-dark-hovered.png', true)
      await darkPage.mouse.move(10, 10)

      // R1 Left Sidebar 8_21 dark-mode screenshots at 1280x800, 1440x1000, 1280x600, and 390x844
      await saveNamedScreenshot(darkPage, 'sidebar-8_21-dark-1280x800.png')
      await darkPage.setViewportSize({ width: 1440, height: 1000 })
      await darkPage.waitForTimeout(200)
      await saveNamedScreenshot(darkPage, 'sidebar-8_21-dark-1440x1000.png')
      await darkPage.setViewportSize({ width: 1280, height: 600 })
      await darkPage.waitForTimeout(200)
      await saveNamedScreenshot(darkPage, 'sidebar-8_21-dark-1280x600.png')
      await darkPage.setViewportSize({ width: 390, height: 844 })
      await darkPage.waitForTimeout(250)
      await darkPage.locator('button.sidebar-toggle').click()
      await darkPage.waitForTimeout(280)
      await saveNamedScreenshot(darkPage, 'sidebar-8_21-dark-390x844.png')
    } finally {
      await darkCtx.close()
    }

    // Light-mode context (2x DPR) for R3 Gizmo light-mode comparison screenshots
    const lightCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      colorScheme: 'light',
    })
    try {
      const lightPage = await lightCtx.newPage()
      lightPage.on('pageerror', (err) => pageErrors.push(err.message))
      lightPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text())
      })
      await lightPage.addInitScript(() => {
        try {
          localStorage.setItem('isotopia.lang', 'en')
          localStorage.setItem('isotopia.sidebar.v1', 'true')
          localStorage.setItem('isotopia.sidebar.width.v1', '280')
        } catch {}
      })
      await lightPage.goto(baseUrl, { waitUntil: 'networkidle' })
      await lightPage.waitForSelector('.viewport:not(.waiting) canvas', { timeout: 10000 })
      await waitForIdle(lightPage)
      await saveNamedScreenshot(lightPage, 'gizmo-light-studio.png')
      await captureClippedGizmo(lightPage, 'gizmo-light-resting.png', false)
      await captureClippedGizmo(lightPage, 'gizmo-light-hovered.png', true)
    } finally {
      await lightCtx.close()
    }
  }

  // 6e. v0.4.2 R1-R5 Verification Suite: Dual Theme & WCAG AA, KaTeX & Sidebar Collapse, Disk-Band, Local-Diff, Layout Morph & Robustness
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.waitForTimeout(200)
  await ensureDesktopSidebarOpen(page)

  // Ensure English locale & default light/system theme & clean 4_1 state
  if ((await page.locator('.knot-sidebar-title h2').innerText()) !== 'Library') {
    await page.getByRole('button', { name: 'English' }).click()
  }
  await page.locator('#tab0').click()
  await braidInput.fill('AbAb')
  await waitForIdle(page)

  // Ensure Manage groups is open so .knot-group-chip is visible during WCAG AA contrast audit
  const manageGroupsBtn = page.locator('.knot-sidebar').getByRole('button', { name: 'Manage groups' })
  if ((await manageGroupsBtn.getAttribute('aria-expanded')) !== 'true') {
    await manageGroupsBtn.click()
  }
  if ((await page.locator('.knot-group-chip').count()) === 0) {
    await page.locator('.knot-sidebar').getByLabel('New group name').fill('Contrast Check')
    await page.locator('.knot-group-create button[type="submit"]').click()
  }
  await page.locator('.knot-group-chip').first().waitFor()

  const auditDomContrast = async (expectedTheme) => {
    const runSingleAudit = (includeLayoutButtons) =>
      page.evaluate((checkLayoutBtns) => {
        const parseRgba = (str) => {
          if (!str || str === 'none' || str === 'transparent') return null
          const m = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i)
          if (!m) return null
          return {
            r: Number(m[1]),
            g: Number(m[2]),
            b: Number(m[3]),
            a: m[4] === undefined ? 1 : Number(m[4]),
          }
        }
        const blend = (fg, bg) => {
          const a = fg.a
          return {
            r: fg.r * a + bg.r * (1 - a),
            g: fg.g * a + bg.g * (1 - a),
            b: fg.b * a + bg.b * (1 - a),
            a: 1,
          }
        }
        const effectiveBg = (el) => {
          const chain = []
          for (let cur = el; cur; cur = cur.parentElement) chain.push(cur)
          chain.reverse()
          const rootBg = parseRgba(getComputedStyle(document.documentElement).backgroundColor)
          let acc = rootBg && rootBg.a > 0 ? { ...rootBg, a: 1 } : { r: 255, g: 255, b: 255, a: 1 }
          for (const node of chain) {
            const c = parseRgba(getComputedStyle(node).backgroundColor)
            if (c && c.a > 0) acc = blend(c, acc)
          }
          return acc
        }
        const luminance = ({ r, g, b }) => {
          const lin = (v) => {
            const s = v / 255
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
          }
          return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
        }
        const contrastRatio = (c1, c2) => {
          const l1 = luminance(c1)
          const l2 = luminance(c2)
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
        }

        const textSelectors = [
          '.brand span',
          '.panel h3',
          '.knot-sidebar-title h2',
          '.knot-count',
          '.knot-item-title',
          '.knot-info-grid dt',
          '.knot-info-grid dd',
          '.metrics dt',
          '.metrics dd',
          '.telemetry',
          '.caption h1',
          '.caption-meta',
          '.tabs button[aria-selected="true"]',
          '.top-end > .solid',
          '.knot-info-actions button.solid',
          '.knot-info-actions button.outline',
        ]
        const textFailures = []
        let checkedText = 0
        for (const sel of textSelectors) {
          const el = document.querySelector(sel)
          if (!el || getComputedStyle(el).display === 'none') continue
          const cs = getComputedStyle(el)
          const fgRaw = parseRgba(cs.color)
          const bg = effectiveBg(el)
          if (!fgRaw) continue
          const fg = fgRaw.a < 1 ? blend(fgRaw, bg) : fgRaw
          const ratio = contrastRatio(fg, bg)
          const fontSize = parseFloat(cs.fontSize) || 14
          const fontWeight = parseFloat(cs.fontWeight) || 400
          const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700)
          const minReq = isLarge ? 3.0 : 4.5
          checkedText++
          if (ratio < minReq) {
            textFailures.push(`${sel}: ratio=${ratio.toFixed(2)} < ${minReq} (fg=${cs.color}, bg=rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)}))`)
          }
        }

        // Check OrientationGizmo puck text contrast (>= 4.5:1) against every gradient stop / fill
        const gizmoSvg = document.querySelector('.orientation-gizmo svg')
        for (const code of ['+X', '+Y', '+Z']) {
          const node = gizmoSvg?.querySelector(`g[data-gizmo-node="${code}"]`)
          const circle = node?.querySelector('circle')
          const textEl = node?.querySelector('text')
          if (!circle || !textEl) {
            textFailures.push(`.orientation-gizmo g[data-gizmo-node="${code}"]: missing circle or text`)
            continue
          }
          const fgRaw = parseRgba(getComputedStyle(textEl).fill)
          if (!fgRaw) {
            textFailures.push(`.orientation-gizmo ${code} text: unparseable fill ${getComputedStyle(textEl).fill}`)
            continue
          }
          const fillAttr = circle.getAttribute('fill') ?? getComputedStyle(circle).fill
          const urlMatch = fillAttr && fillAttr.match(/^url\(#([^)]+)\)$/)
          const puckColors = []
          if (urlMatch) {
            const grad = gizmoSvg.querySelector(`#${CSS.escape(urlMatch[1])}`)
            if (grad) {
              for (const stop of grad.querySelectorAll('stop')) {
                const sc = parseRgba(getComputedStyle(stop).stopColor || stop.getAttribute('stop-color'))
                if (sc) puckColors.push(sc)
              }
            }
          } else {
            const solid = parseRgba(getComputedStyle(circle).fill)
            if (solid) puckColors.push(solid)
          }
          if (puckColors.length === 0) {
            textFailures.push(`.orientation-gizmo ${code}: could not resolve puck background color`)
            continue
          }
          for (const bgCol of puckColors) {
            const fg = fgRaw.a < 1 ? blend(fgRaw, bgCol) : fgRaw
            const ratio = contrastRatio(fg, bgCol)
            checkedText++
            if (ratio < 4.5) {
              textFailures.push(`.orientation-gizmo puck ${code} text: ratio=${ratio.toFixed(2)} < 4.5`)
            }
          }
        }

        const uiBorderChecks = checkLayoutBtns
          ? [['.layout-options button', 'borderTopColor']]
          : [
              ['.word', 'borderTopColor'],
              ['.knot-collection-row select', 'borderTopColor'],
              ['.knot-group-chip', 'borderTopColor'],
              ['.knot-sidebar-filters select', 'borderTopColor'],
              ['.knot-info-actions button.outline', 'borderTopColor'],
              ['.tools > button:not(.icon)', 'borderTopColor'],
              ['.view-modes', 'borderTopColor'],
              ['.layers', 'borderTopColor'],
            ]
        const uiFailures = []
        let checkedUi = 0
        for (const [sel, prop] of uiBorderChecks) {
          const el = document.querySelector(sel)
          if (!el) {
            uiFailures.push(`${sel}: missing from DOM during ${prop} audit`)
            continue
          }
          const cs = getComputedStyle(el)
          const borderRaw = parseRgba(cs[prop])
          const bg = effectiveBg(el.parentElement ?? el)
          if (!borderRaw) {
            uiFailures.push(`${sel} (${prop}): unparseable ${cs[prop]}`)
            continue
          }
          const borderCol = borderRaw.a < 1 ? blend(borderRaw, bg) : borderRaw
          const ratio = contrastRatio(borderCol, bg)
          checkedUi++
          if (ratio < 3.0) {
            uiFailures.push(`${sel} (${prop}): ratio=${ratio.toFixed(2)} < 3.0`)
          }
        }

        if (!checkLayoutBtns) {
          const backdrop = document.querySelector('.orientation-gizmo .gizmo-backdrop')
          const stageEl = document.querySelector('.stage')
          if (!backdrop || !stageEl) {
            uiFailures.push('.orientation-gizmo .gizmo-backdrop: missing from DOM')
          } else {
            const strokeRaw = parseRgba(getComputedStyle(backdrop).stroke)
            const stageBg = effectiveBg(stageEl)
            if (!strokeRaw) {
              uiFailures.push(`.orientation-gizmo .gizmo-backdrop stroke: unparseable ${getComputedStyle(backdrop).stroke}`)
            } else {
              const strokeCol = strokeRaw.a < 1 ? blend(strokeRaw, stageBg) : strokeRaw
              const ratio = contrastRatio(strokeCol, stageBg)
              checkedUi++
              if (ratio < 3.0) {
                uiFailures.push(`.orientation-gizmo .gizmo-backdrop (--gizmo-border): ratio=${ratio.toFixed(2)} < 3.0`)
              }
            }
          }
        }

        return { checkedText, textFailures, checkedUi, uiFailures }
      }, includeLayoutButtons)

    const tab0Report = await runSingleAudit(false)
    await page.locator('#tab1').click()
    await page.waitForSelector('.layout-options button')
    const tab1Report = await runSingleAudit(true)
    await page.locator('#tab0').click()

    const checkedText = tab0Report.checkedText
    const checkedUi = tab0Report.checkedUi + tab1Report.checkedUi
    const textFailures = [...tab0Report.textFailures, ...tab1Report.textFailures]
    const uiFailures = [...tab0Report.uiFailures, ...tab1Report.uiFailures]

    assert.ok(checkedText >= 15, `${expectedTheme}: must audit >= 15 text elements (incl. gizmo pucks)`)
    assert.ok(checkedUi >= 10, `${expectedTheme}: must audit >= 10 UI control borders`)
    assert.deepEqual(textFailures, [], `${expectedTheme} WCAG AA text contrast failures`)
    assert.deepEqual(uiFailures, [], `${expectedTheme} WCAG AA UI contrast failures`)
  }

  // R1: Dual Theme cycle (system -> light -> dark -> system), dark ground #151c1a, and DOM WCAG AA contrast audit
  const themeBtn = page.locator('button[data-theme-mode]')
  assert.equal(await themeBtn.getAttribute('data-theme-mode'), 'system')

  await themeBtn.click()
  assert.equal(await themeBtn.getAttribute('data-theme-mode'), 'light')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light')
  await page.waitForTimeout(180)
  await auditDomContrast('light')

  await themeBtn.click()
  assert.equal(await themeBtn.getAttribute('data-theme-mode'), 'dark')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  await page.waitForFunction(() => {
    const stage = document.querySelector('.stage')
    const solid = document.querySelector('.top-end > .solid')
    return stage?.classList.contains('dark') &&
      getComputedStyle(stage).backgroundColor === 'rgb(21, 28, 26)' &&
      solid && getComputedStyle(solid).backgroundColor === 'rgb(76, 209, 184)'
  })
  await auditDomContrast('dark')

  // Cycle dark -> system (back to light in this context) and close Manage groups
  await themeBtn.click()
  assert.equal(await themeBtn.getAttribute('data-theme-mode'), 'system')
  if ((await manageGroupsBtn.getAttribute('aria-expanded')) === 'true') {
    await manageGroupsBtn.click()
  }

  // R1 / Security: Verify boot.js loaded from 'self' with zero inline scripts and zero CSP violations under desktop CSP
  assert.ok(bootJsStatuses.includes(200), `Expected boot.js HTTP 200, got ${JSON.stringify(bootJsStatuses)}`)
  assert.equal(
    await page.evaluate(() => document.querySelectorAll('script:not([src])').length),
    0,
    'Built HTML must contain zero inline <script> tags',
  )
  assert.equal(
    await page.evaluate(() => Boolean(document.querySelector('script[src="./boot.js"]'))),
    true,
    'Built HTML must reference ./boot.js',
  )
  assert.deepEqual(await page.evaluate(() => window.__cspViolations), [], 'Main page must have zero CSP violations')

  const cspCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  try {
    const cspPage = await cspCtx.newPage()
    const cspBootStatuses = []
    const cspViolations = []
    cspPage.on('pageerror', (err) => pageErrors.push(`CSP pageerror: ${err.message}`))
    cspPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`CSP console.error: ${msg.text()}`)
    })
    cspPage.on('response', (res) => {
      try {
        if (new URL(res.url()).pathname.endsWith('/boot.js')) cspBootStatuses.push(res.status())
      } catch {}
    })
    await cspPage.route('**/*', async (route) => {
      const response = await route.fetch()
      const headers = {
        ...response.headers(),
        'content-security-policy':
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob: data:; " +
          "connect-src 'self' blob: data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      }
      await route.fulfill({ response, headers })
    })
    await cspPage.addInitScript(() => {
      window.__cspEvents = []
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__cspEvents.push({
          directive: e.violatedDirective,
          blockedURI: e.blockedURI,
          sourceFile: e.sourceFile,
        })
      })
      try {
        localStorage.setItem('isotopia.theme', 'dark')
        localStorage.setItem('isotopia.lang', 'zh')
      } catch {}
    })
    await cspPage.goto(baseUrl, { waitUntil: 'networkidle' })
    await cspPage.waitForSelector('.viewport:not(.waiting) canvas', { timeout: 10000 })
    const bootCheck = await cspPage.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      colorScheme: document.querySelector('meta[name="color-scheme"]')?.getAttribute('content'),
      lang: document.documentElement.lang,
      cspEvents: window.__cspEvents,
      inlineScripts: document.querySelectorAll('script:not([src])').length,
      stageDark: document.querySelector('.stage')?.classList.contains('dark'),
    }))
    assert.ok(cspBootStatuses.includes(200), `CSP context boot.js must return 200, got ${JSON.stringify(cspBootStatuses)}`)
    assert.deepEqual(bootCheck.cspEvents, [], 'Desktop CSP context must record zero securitypolicyviolation events')
    assert.deepEqual(cspViolations, [])
    assert.equal(bootCheck.inlineScripts, 0)
    assert.equal(bootCheck.theme, 'dark')
    assert.equal(bootCheck.colorScheme, 'dark')
    assert.equal(bootCheck.lang, 'zh-CN')
    assert.equal(bootCheck.stageDark, true)
  } finally {
    await cspCtx.close()
  }

  // R1: Compact TitleBar overflow check at 360px and 390px
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 780 })
    await page.waitForTimeout(200)
    const topReport = await page.evaluate(() => {
      const docOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
      const top = document.querySelector('.top')
      const topRect = top.getBoundingClientRect()
      const topOverflow = top.scrollWidth > top.clientWidth + 1
      const clipped = []
      for (const child of top.querySelectorAll('button, .brand')) {
        const cs = getComputedStyle(child)
        if (cs.display === 'none' || cs.visibility === 'hidden') continue
        const r = child.getBoundingClientRect()
        if (r.width === 0) continue
        if (r.right > topRect.right + 1 || r.left < topRect.left - 1) {
          clipped.push(`${child.className}: [${r.left.toFixed(1)}, ${r.right.toFixed(1)}] vs [${topRect.left.toFixed(1)}, ${topRect.right.toFixed(1)}]`)
        }
      }
      return { docOverflow, topOverflow, clipped }
    })
    assert.equal(topReport.docOverflow, false, `${width}px: zero document horizontal overflow`)
    assert.equal(topReport.topOverflow, false, `${width}px: .top scrollWidth <= clientWidth`)
    assert.deepEqual(topReport.clipped, [], `${width}px: all .top controls stay within TitleBar bounds`)
  }

  // R2: KaTeX formulas across Construction, KnotSidebar, MathPanel, Help + baseline alignment + Sidebar 220px collapse
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.waitForTimeout(200)
  await ensureDesktopSidebarOpen(page)

  // Select 9_35 and enable Fewer bands so Construction, MathPanel, and KnotInfo all display rich KaTeX
  const knot935R2 = await prepareSidebarKnotSearch(page, '9_35')
  await knot935R2.click()
  await waitForIdle(page)
  await clearSidebarSearch(page)
  await page.locator('#tab0').click()
  await verifyTransitionCycle(page, () => page.getByRole('button', { name: 'Fewer bands' }).click(), { expectedReason: 'reduction-toggle' })

  const checkKatexSection = async (containerSelector, minKatexCount, label) => {
    const res = await page.evaluate(({ sel, minCount }) => {
      const root = document.querySelector(sel)
      if (!root) return { missing: true }
      const katexEls = [...root.querySelectorAll('.katex')]
      const fallbackCount = root.querySelectorAll('.math-fallback').length
      const zeroSize = katexEls.filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width <= 0 || r.height <= 0
      }).length
      const baselineIssues = []
      for (const inlineWrap of root.querySelectorAll('.math-inline')) {
        const katex = inlineWrap.querySelector('.katex')
        const parent = inlineWrap.parentElement
        if (!katex || !parent) continue
        const bases = [...katex.querySelectorAll('.katex-html > .katex-base')]
        const targets = bases.length > 0 ? bases : [katex]
        const textRects = []
        const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT)
        let node
        while ((node = walker.nextNode())) {
          if (inlineWrap.contains(node) || !node.nodeValue?.trim()) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          for (const r of range.getClientRects()) {
            if (r.width > 0 && r.height > 0) textRects.push(r)
          }
        }
        for (const tEl of targets) {
          const kRect = tEl.getBoundingClientRect()
          if (kRect.width === 0 || kRect.height === 0) continue
          const kMidY = (kRect.top + kRect.bottom) / 2
          const sameLineRect = textRects.find((r) => {
            const rMidY = (r.top + r.bottom) / 2
            return Math.abs(kMidY - rMidY) < Math.min(kRect.height, r.height) * 0.65
          })
          if (sameLineRect && Math.abs(kRect.bottom - sameLineRect.bottom) > 8) {
            baselineIssues.push(`diff=${Math.abs(kRect.bottom - sameLineRect.bottom).toFixed(1)}px (${inlineWrap.textContent?.slice(0, 24)})`)
          }
        }
      }
      const docOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
      return {
        missing: false,
        count: katexEls.length,
        minOk: katexEls.length >= minCount,
        fallbackCount,
        zeroSize,
        baselineIssues,
        docOverflow,
      }
    }, { sel: containerSelector, minCount: minKatexCount })
    assert.equal(res.missing, false, `${label}: container ${containerSelector} must exist`)
    assert.equal(res.minOk, true, `${label}: expected >= ${minKatexCount} .katex elements, got ${res.count}`)
    assert.equal(res.fallbackCount, 0, `${label}: zero .math-fallback expected`)
    assert.equal(res.zeroSize, 0, `${label}: all .katex elements must have non-zero size`)
    assert.deepEqual(res.baselineIssues, [], `${label}: KaTeX baseline alignment within tolerance`)
    assert.equal(res.docOverflow, false, `${label}: zero horizontal page overflow`)
  }

  await checkKatexSection('aside.panel', 2, 'Tab0 Construction & Torus')
  await checkKatexSection('.knot-info-card', 2, 'KnotSidebar KnotInfo')
  await page.locator('#tab3').click()
  await page.waitForSelector('.panel-body .katex')
  await checkKatexSection('aside.panel', 5, 'Tab3 MathPanel')
  await page.locator('#tab0').click()

  // Strict "Sync"/"Open" and "同步"/"打开" bottom action labels
  assert.deepEqual(await page.locator('.knot-info-actions button .knot-action-label').allInnerTexts(), ['Sync', 'Open'])
  await page.getByRole('button', { name: '简体中文' }).click()
  assert.deepEqual(await page.locator('.knot-info-actions button .knot-action-label').allInnerTexts(), ['同步', '打开'])
  await page.getByRole('button', { name: 'English' }).click()

  // Resize sidebar to 220px via resizer drag -> icon-only collapse with valid tooltips and zero clipping
  const sbResizer = page.locator('.sidebar-resizer')
  const sbResizerBox = await sbResizer.boundingBox()
  const mainLeft220 = await page.evaluate(() => document.querySelector('main').getBoundingClientRect().left)
  await page.mouse.move(sbResizerBox.x + sbResizerBox.width / 2, sbResizerBox.y + sbResizerBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(mainLeft220 + 220, sbResizerBox.y + sbResizerBox.height / 2, { steps: 5 })
  await page.mouse.up()
  await page.waitForTimeout(200)

  const collapsedActions = await page.evaluate(() => {
    const sb = document.querySelector('.knot-sidebar')
    const cardEl = document.querySelector('.knot-info-card')
    const actionsEl = document.querySelector('.knot-info-actions')
    const labels = [...document.querySelectorAll('.knot-info-actions .knot-action-label')]
    const buttons = [...document.querySelectorAll('.knot-info-actions button')]
    return {
      sidebarWidth: sb.getBoundingClientRect().width,
      labelsCollapsed: labels.every((el) => el.getBoundingClientRect().width <= 1 && getComputedStyle(el).opacity === '0'),
      attrsValid: buttons.every((btn) =>
        Boolean(btn.getAttribute('aria-label')) &&
        Boolean(btn.getAttribute('title')) &&
        Boolean(btn.getAttribute('data-tooltip')),
      ),
      noClip:
        actionsEl.scrollWidth <= actionsEl.clientWidth + 1 &&
        buttons.every((btn) => btn.getBoundingClientRect().right <= cardEl.getBoundingClientRect().right + 1),
    }
  })
  assert.ok(Math.abs(collapsedActions.sidebarWidth - 220) <= 2, `Expected 220px sidebar, got ${collapsedActions.sidebarWidth}`)
  assert.equal(collapsedActions.labelsCollapsed, true, 'At 220px, .knot-action-label must collapse to icon-only')
  assert.equal(collapsedActions.attrsValid, true, 'Collapsed icon buttons must preserve aria-label, title, and data-tooltip')
  assert.equal(collapsedActions.noClip, true, 'Collapsed icon buttons must have zero horizontal clipping')

  // Restore sidebar width to 280px using End keyboard shortcut on resizer
  await sbResizer.focus()
  await page.keyboard.press('End')
  await page.waitForTimeout(260)

  // R2: Help modal displays KaTeX formulas + KnotInfo Data sources / 数据来源 attribution
  await page.getByRole('button', { name: 'Help' }).click()
  await page.waitForSelector('dialog[open]')
  await checkKatexSection('dialog[open]', 4, 'Help modal')
  const helpEn = await page.locator('dialog[open]').innerText()
  assert.ok(helpEn.includes('Data sources'), 'Help modal must include Data sources heading')
  assert.ok(helpEn.includes('knotinfo.org') && helpEn.includes('Cha') && helpEn.includes('Livingston'), 'Help modal must cite KnotInfo authors & domain')
  assert.ok(helpEn.includes('v0.4.2'), 'Help modal must include v0.4.2')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('dialog[open]'))

  await page.getByRole('button', { name: '简体中文' }).click()
  await page.getByRole('button', { name: '帮助' }).click()
  await page.waitForSelector('dialog[open]')
  const helpZh = await page.locator('dialog[open]').innerText()
  assert.ok(helpZh.includes('数据来源'), 'Chinese Help modal must include 数据来源 heading')
  assert.ok(helpZh.includes('knotinfo.org') && helpZh.includes('Cha') && helpZh.includes('Livingston'), 'Chinese Help modal must cite KnotInfo authors & domain')
  assert.ok(helpZh.includes('v0.4.2'), 'Chinese Help modal must include v0.4.2')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('dialog[open]'))
  await page.getByRole('button', { name: 'English' }).click()

  // R3: Shape tab has 8 layout buttons, 0 .layout-tag subtitles, 2nd button is Disk-Band / 双圆盘 + 辫, and Disk-Band renders cleanly
  await page.locator('#tab0').click()
  await braidInput.fill('AbAb')
  await waitForIdle(page)
  await page.locator('#tab1').click()
  assert.equal(await page.locator('.layout-options button').count(), 8)
  assert.equal(await page.locator('.layout-options .layout-tag').count(), 0, 'Shape tab must have zero .layout-tag subtitles')
  assert.equal(await page.locator('.layout-options button').nth(1).innerText(), 'Disk-Band')
  await page.getByRole('button', { name: '简体中文' }).click()
  assert.equal(await page.locator('.layout-options button').nth(1).innerText(), '双圆盘 + 辫')
  await page.getByRole('button', { name: 'English' }).click()

  const classicShot = await page.locator('.viewport canvas').screenshot()
  const seqBeforeDiskBand = (await getTransition(page)).seq
  await page.locator('.layout-options button', { hasText: 'Disk-Band' }).click()
  await page.waitForFunction(
    (prevSeq) => {
      const vp = document.querySelector('.viewport')
      return Number(vp?.dataset.transitionSeq ?? '0') > prevSeq && vp?.dataset.transitionState === 'idle'
    },
    seqBeforeDiskBand,
  )
  assert.ok((await page.locator('.caption-meta').innerText()).includes('Disk-Band'))
  const diskBandShot = await page.locator('.viewport canvas').screenshot()
  assert.notEqual(Buffer.compare(classicShot, diskBandShot), 0, 'Switching to Disk-Band must render updated geometry')

  // Reset to Classic and 1 -2 1 -2 for R4.1 & R4.2 tests
  const seqBeforeClassicReset = (await getTransition(page)).seq
  await page.locator('.layout-options button', { hasText: 'Classic' }).click()
  await page.waitForFunction(
    (prevSeq) => {
      const vp = document.querySelector('.viewport')
      return Number(vp?.dataset.transitionSeq ?? '0') > prevSeq && vp?.dataset.transitionState === 'idle'
    },
    seqBeforeClassicReset,
  )
  await page.locator('#tab0').click()
  await braidInput.fill('1 -2 1 -2')
  await page.waitForFunction(() => [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent).join(',') === '3,4,1,1')
  await waitForIdle(page)

  // Helper to record all transition attribute mutations on .viewport
  const startTransitionTrace = () =>
    page.evaluate(() => {
      const vp = document.querySelector('.viewport')
      window.__trTrace = []
      const push = () => {
        window.__trTrace.push({
          state: vp.dataset.transitionState,
          reason: vp.dataset.transitionReason,
          mode: vp.dataset.transitionMode,
          seq: Number(vp.dataset.transitionSeq ?? '0'),
        })
      }
      push()
      window.__trObs = new MutationObserver(push)
      window.__trObs.observe(vp, {
        attributes: true,
        attributeFilter: ['data-transition-state', 'data-transition-reason', 'data-transition-mode', 'data-transition-seq'],
      })
    })
  const stopTransitionTrace = () =>
    page.evaluate(() => {
      window.__trObs?.disconnect()
      delete window.__trObs
      return window.__trTrace
    })

  // R4.1: Same-strand same-length braid edit (1 -2 1 -2 -> 1 2 1 -2) uses local-diff and resolves to idle
  const seqBeforeLocalDiff = (await getTransition(page)).seq
  await startTransitionTrace()
  await braidInput.fill('1 2 1 -2')
  await page.waitForFunction(
    (prevSeq) => {
      const vp = document.querySelector('.viewport')
      return Number(vp?.dataset.transitionSeq ?? '0') > prevSeq && vp?.dataset.transitionState === 'idle'
    },
    seqBeforeLocalDiff,
  )
  const localDiffTrace = await stopTransitionTrace()
  assert.ok(
    localDiffTrace.some((t) => t.reason === 'braid-edit' && t.mode === 'local-diff'),
    `Expected local-diff braid-edit in trace: ${JSON.stringify(localDiffTrace)}`,
  )
  assert.equal((await getTransition(page)).state, 'idle')

  // R4.1: Insertion/extreme braid edit (1 1 1 -> 1 1 1 1) falls back cleanly to global
  await braidInput.fill('1 1 1')
  await page.waitForFunction(() => [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent).join(',') === '2,3,1,1')
  await waitForIdle(page)
  await startTransitionTrace()
  await braidInput.fill('1 1 1 1')
  await page.waitForFunction(() => [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent).join(',') === '2,4,2,1')
  await waitForIdle(page)
  const globalTrace = await stopTransitionTrace()
  assert.ok(
    globalTrace.some((t) => t.reason === 'braid-edit'),
    `Expected braid-edit in trace: ${JSON.stringify(globalTrace)}`,
  )
  assert.equal(
    globalTrace.some((t) => t.mode === 'local-diff'),
    false,
    `Length-changing braid edit must fall back to global, got: ${JSON.stringify(globalTrace)}`,
  )
  assert.equal((await getTransition(page)).state, 'idle')

  // R4.2: Layout morph across layouts + rAF cadence check
  await braidInput.fill('AbAb')
  await page.waitForFunction(() => [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent).join(',') === '3,4,1,1')
  await waitForIdle(page)
  await page.locator('#tab1').click()

  const seqBeforeMorph = (await getTransition(page)).seq
  await startTransitionTrace()
  await page.evaluate(() => {
    window.__rafStamps = []
    window.__rafActive = true
    const tick = (now) => {
      window.__rafStamps.push(now)
      if (window.__rafActive) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await page.locator('.layout-options button', { hasText: 'Domes' }).click()
  await page.waitForFunction(
    (prevSeq) => {
      const vp = document.querySelector('.viewport')
      return Number(vp?.dataset.transitionSeq ?? '0') > prevSeq && vp?.dataset.transitionState === 'idle'
    },
    seqBeforeMorph,
  )
  const morphRaf = await page.evaluate(() => {
    window.__rafActive = false
    const s = window.__rafStamps
    let maxGapMs = 0
    for (let i = 1; i < s.length; i++) {
      const gap = s[i] - s[i - 1]
      if (gap > maxGapMs) maxGapMs = gap
    }
    const spanMs = s.length >= 2 ? s[s.length - 1] - s[0] : 0
    const avgFps = spanMs > 0 ? ((s.length - 1) * 1000) / spanMs : 0
    return { frameCount: s.length, spanMs, maxGapMs, avgFps }
  })
  const morphTrace = await stopTransitionTrace()
  assert.ok(
    morphTrace.some((t) => t.reason === 'layout-morph' && t.mode === 'layout-morph'),
    `Expected layout-morph in trace: ${JSON.stringify(morphTrace)}`,
  )
  assert.ok(morphRaf.frameCount >= 8, `Expected >= 8 rAF frames during layout morph, got ${morphRaf.frameCount}`)
  assert.ok(morphRaf.maxGapMs < 350, `Layout morph must not stall main thread (maxGap=${morphRaf.maxGapMs.toFixed(1)}ms)`)
  console.log(`Layout morph rAF cadence: frames=${morphRaf.frameCount}, avgFps=${morphRaf.avgFps.toFixed(1)}, maxGap=${morphRaf.maxGapMs.toFixed(1)}ms`)

  // R4.2: Rapid mid-morph layout switching + theme toggles during active animation
  const seqBeforeRapid = (await getTransition(page)).seq
  await page.locator('.layout-options button', { hasText: 'Circular braid' }).click()
  await page.waitForTimeout(90)
  await page.locator('.layout-options button', { hasText: 'Petals' }).click()
  await themeBtn.click()
  await page.waitForTimeout(70)
  await page.locator('.layout-options button', { hasText: 'Ribbon' }).click()
  await themeBtn.click()
  await page.waitForTimeout(70)
  await page.locator('.layout-options button', { hasText: 'Classic' }).click()
  await themeBtn.click()
  await page.waitForFunction(
    (prevSeq) => {
      const vp = document.querySelector('.viewport')
      const meta = document.querySelector('.caption-meta')?.textContent ?? ''
      return Number(vp?.dataset.transitionSeq ?? '0') > prevSeq &&
        vp?.dataset.transitionState === 'idle' &&
        meta.includes('Classic')
    },
    seqBeforeRapid,
  )
  assert.equal(await themeBtn.getAttribute('data-theme-mode'), 'system')
  assert.deepEqual(await getTransition(page), {
    state: 'idle',
    reason: 'none',
    mode: 'global',
    seq: (await getTransition(page)).seq,
  })
  assert.ok(await page.locator('.viewport:not(.waiting) canvas').isVisible())

  assert.deepEqual(pageErrors, [], `Unexpected pageerrors: ${pageErrors.join('; ')}`)
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
  console.log('Playwright E2E suite passed (all desktop, mobile, WebGL2 recovery, 9_35 export, R1-R5, and drag-resize checks).')
  if (capturedScreenshots.length > 0) {
    console.log('Captured screenshots:\n' + capturedScreenshots.join('\n'))
  }
} finally {
  for (const f of tempFiles) {
    try { rmSync(f, { force: true }) } catch {}
  }
  await browser?.close()
  await server.close()
}
