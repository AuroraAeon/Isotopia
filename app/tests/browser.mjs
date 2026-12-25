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
  await page.locator('#tab0').click()

  // 2. 9_35 reduction (5 disks / 6 bands / genus 1) + BandsearchRecord JSON export (MathPanel & Export modal)
  const braidInput = page.locator('input[aria-label="Braid word"]')
  await braidInput.fill('AABaBBCbbDcBDC')
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return dds.join(',') === '5,14,1,5'
  })

  await page.getByRole('button', { name: 'Fewer bands' }).click()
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

  // 3. Interactive crossing flip in Diagram
  await page.locator('#tab0').click()
  await braidInput.fill('AAA')
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return dds.join(',') === '2,3,1,1'
  })
  const firstPicker = page.locator('.diagram .pickers button').first()
  assert.equal(await firstPicker.innerText(), 'A')
  await firstPicker.click()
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
  }

  // Long word: 1,000 crossings
  await braidInput.fill('A'.repeat(1000))
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return !!document.querySelector('.viewport:not(.waiting) canvas') && dds[0] === '2' && dds[1] === '1000'
  }, { timeout: 15000 })

  // Rapid consecutive edits
  for (const w of ['A', 'AB', 'ABa', 'ABaB', 'AbAb']) {
    await braidInput.fill(w)
  }
  await page.waitForFunction(() => {
    const dds = [...document.querySelectorAll('.metrics dd')].map((x) => x.textContent)
    return !!document.querySelector('.viewport:not(.waiting) canvas') && dds.join(',') === '3,4,1,1'
  })

  // Invalid mixed-parity input: inline #braid-error, NO .blocker over canvas
  await braidInput.fill('A2A')
  await page.waitForSelector('#braid-error', { timeout: 5000 })
  assert.equal(await page.locator('.stage .blocker').count(), 0, 'Syntax/semantic braid error must not place .blocker over canvas')
  await page.getByRole('button', { name: 'Load figure eight' }).click()
  await page.waitForFunction(() => !document.querySelector('#braid-error'))

  // 5. WebGL context loss -> CPU fallback -> PNG export fallback -> restoreContext() -> WebGL 2 recovery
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
  }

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
