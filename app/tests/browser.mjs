import assert from 'node:assert/strict'
import { readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { preview } from 'vite'

const server = await preview({ preview: { port: 0, host: '127.0.0.1' } })
const baseUrl = server.resolvedUrls.local[0]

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

async function getTransition(page) {
  return page.locator('.viewport').evaluate((el) => ({
    state: el.dataset.transitionState ?? '',
    reason: el.dataset.transitionReason ?? '',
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
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text()
      if (expectContextLoss && /CONTEXT_LOST_WEBGL|context lost/i.test(text)) return
      consoleErrors.push(text)
    }
  })

  // Force English locale for deterministic label assertions
  await page.addInitScript(() => {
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
  assert.deepEqual(await getTransition(page), { state: 'idle', reason: 'none', seq: seqBeforeNonTrigger })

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
  assert.deepEqual(await getTransition(page), { state: 'idle', reason: 'none', seq: seqBeforeSliders })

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
  await page.locator('.examples button[title="AAAAA"]').click()
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return dds.join(',') === '2,5,1,2'
  }, undefined, { timeout: 3000 })
  await waitForIdle(page, 1000)
  const disabledSawFlight = await page.evaluate(() => {
    window.__disabledObserver?.disconnect()
    delete window.__disabledObserver
    return window.__disabledSawFlight
  })
  assert.equal(disabledSawFlight, false, 'Disabled transitions toggle must settle instantaneously')
  assert.deepEqual(await getTransition(page), { state: 'idle', reason: 'none', seq: seqBeforeDisabled })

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
  await verifyTransitionCycle(
    page,
    () => page.locator('.examples button[title="AbAb"]').click(),
    { expectedReason: 'knot-switch', expectedMetrics: ['3', '4', '1', '1'], timeout: 20000 },
  )
  await page.waitForFunction(() => document.querySelectorAll('.zoom button')[1]?.textContent === '100%', undefined, { timeout: 5000 })

  await page.locator('#tab2').click()
  await resetTransBtn.click()
  await page.locator('#tab0').click()

  // 1c. R2 (Knot Switch): Examples preset button + 249-knot Library modal
  await verifyTransitionCycle(
    page,
    () => page.locator('.examples button[title="AAAAA"]').click(),
    { expectedReason: 'knot-switch', expectedMetrics: ['2', '5', '1', '2'], checkPixels: true },
  )

  await verifyTransitionCycle(
    page,
    async () => {
      await page.getByRole('button', { name: /Table/ }).click()
      await page.waitForSelector('dialog[open]')
      await page.locator('dialog[open]').getByRole('button', { name: '6_1' }).click()
    },
    { expectedReason: 'knot-switch', expectedMetrics: ['4', '7', '1', '2'], checkPixels: true },
  )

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
    return dds[0] === '5' && dds[3] === '1' && document.body.innerText.includes('14 → 6 bands · g(Σ) = 1')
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
    await verifyTransitionCycle(
      page,
      () => page.locator('.examples button[title="AAAAA"]').click(),
      { expectedReason: 'knot-switch', expectedMetrics: ['2', '5', '1', '2'] },
    )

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
    await verifyTransitionCycle(
      page,
      () => page.locator('.examples button[title="AbAb"]').click(),
      { expectedReason: 'knot-switch', expectedMetrics: ['3', '4', '1', '1'] },
    )
  }

  // 5b. prefers-reduced-motion: reduce -> instant settle to idle without prolonged flight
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

  await page.locator('.examples button[title="AAAAA"]').click()
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return dds.join(',') === '2,5,1,2'
  }, undefined, { timeout: 2000 })
  await waitForIdle(page, 1000)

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
  assert.deepEqual(await getTransition(page), { state: 'idle', reason: 'none', seq: seqBeforeReduced })
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  // 6. Desktop (1400x900) and Mobile (390x844) responsive checks + temp screenshots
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
    const shot = path.join(os.tmpdir(), `isotopia-${label}-${Date.now()}.png`)
    tempFiles.push(shot)
    await page.screenshot({ path: shot, fullPage: label === 'mobile' })
    assert.ok(statSync(shot).size > 1000, `${label}: screenshot non-empty`)
  }

  assert.deepEqual(pageErrors, [], `Unexpected pageerrors: ${pageErrors.join('; ')}`)
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
  console.log('Playwright E2E suite passed (all desktop, mobile, WebGL2 recovery, 9_35 export, and extreme input checks).')
} finally {
  for (const f of tempFiles) {
    try { rmSync(f, { force: true }) } catch {}
  }
  await browser?.close()
  await server.close()
}
