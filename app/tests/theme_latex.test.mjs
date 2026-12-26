import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let server
let MathFormulaModule
let ThemeModule

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  MathFormulaModule = await server.ssrLoadModule('/src/ui/MathFormula.tsx')
  ThemeModule = await server.ssrLoadModule('/src/ui/theme.ts')
})

after(async () => {
  await server?.close()
})

function parseHexColor(hex) {
  const clean = hex.replace('#', '')
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got ${hex}`)
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ]
}

function relativeLuminance(hex) {
  const [r, g, b] = parseHexColor(hex).map(c =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  )
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA)
  const l2 = relativeLuminance(hexB)
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

function extractCssHexTokens(cssText) {
  const tokens = new Map()
  for (const m of cssText.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    tokens.set(m[1], m[2].toLowerCase())
  }
  return tokens
}

test('styles.css defines WCAG AA compliant Light & Dark color tokens and responsive/forced-colors rules', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  const tokens = extractCssHexTokens(css)

  for (const suffix of ['l', 'd']) {
    const mode = suffix === 'l' ? 'light' : 'dark'
    const get = name => {
      const val = tokens.get(`--${name}-${suffix}`)
      assert.ok(val, `Missing token --${name}-${suffix}`)
      return val
    }

    const panel = get('panel')
    const surface = get('surface')
    const elevated = get('elevated')
    const hover = get('hover')
    const pick = get('pick')
    const thBg = get('th-bg')
    const tagBg = get('tag-bg')
    const dangerBg = get('danger-bg')

    const ink = get('ink')
    const quiet = get('quiet')
    const accent = get('accent')
    const accentStrong = get('accent-strong')
    const accentFg = get('accent-fg')
    const danger = get('danger')
    const star = get('star')
    const border = get('border')
    const pickBorder = get('pick-border')
    const focus = get('focus')
    const scrollThumb = get('scroll-thumb')
    const toastBg = get('toast-bg')
    const toastFg = get('toast-fg')

    const textPairs = [
      ['ink on panel', ink, panel, 4.5],
      ['ink on surface', ink, surface, 4.5],
      ['ink on elevated', ink, elevated, 4.5],
      ['ink on hover', ink, hover, 4.5],
      ['ink on pick', ink, pick, 4.5],
      ['quiet on panel', quiet, panel, 4.5],
      ['quiet on surface', quiet, surface, 4.5],
      ['quiet on elevated', quiet, elevated, 4.5],
      ['quiet on hover', quiet, hover, 4.5],
      ['quiet on thBg', quiet, thBg, 4.5],
      ['quiet on tagBg', quiet, tagBg, 4.5],
      ['accent on panel', accent, panel, 4.5],
      ['accent on surface', accent, surface, 4.5],
      ['accent on pick', accent, pick, 4.5],
      ['accentStrong on pick', accentStrong, pick, 4.5],
      ['accentFg on accent', accentFg, accent, 4.5],
      ['accentFg on accentStrong', accentFg, accentStrong, 4.5],
      ['danger on panel', danger, panel, 4.5],
      ['danger on dangerBg', danger, dangerBg, 4.5],
      ['star on panel', star, panel, 4.5],
      ['toastFg on toastBg', toastFg, toastBg, 4.5],
      ['focus on panel', focus, panel, 4.5],
      ['border on panel (UI >= 3:1)', border, panel, 3.0],
      ['border on surface (UI >= 3:1)', border, surface, 3.0],
      ['pickBorder on panel (UI >= 3:1)', pickBorder, panel, 3.0],
      ['pickBorder on pick (UI >= 3:1)', pickBorder, pick, 3.0],
      ['scrollThumb on panel (UI >= 3:1)', scrollThumb, panel, 3.0],
    ]

    for (const [label, fg, bg, minRatio] of textPairs) {
      const ratio = contrastRatio(fg, bg)
      assert.ok(
        ratio >= minRatio,
        `${mode} ${label} (${fg} on ${bg}) contrast ${ratio.toFixed(2)}:1 < ${minRatio}:1`,
      )
    }
  }

  assert.ok(css.includes('light-dark('))
  assert.ok(css.includes(':has(> head > meta[name="color-scheme"][content="dark"])'))
  assert.ok(css.includes(':has(> head > meta[name="color-scheme"][content="light"])'))
  assert.ok(css.includes('@media (forced-colors: active)'))
  assert.ok(css.includes('container: sidebar / inline-size'))
  assert.ok(css.includes('@container sidebar (inline-size <= 252px)'))
  assert.ok(css.includes('@media (max-width: 420px)'))

  // Interactive controls must use --border (>= 3:1), not hairline --line
  for (const selector of [
    /\.knot-collection-row select\s*\{[^}]*border-color:\s*var\(--border\)/,
    /\.knot-group-chip\s*\{[^}]*border:\s*1px solid var\(--border\)/,
    /\.knot-sidebar-filters select\s*\{[^}]*border-color:\s*var\(--border\)/,
    /\.braid-error-actions \.text\s*\{[^}]*border:\s*1px solid var\(--border\)/,
    /\.layout-options button\s*\{[^}]*border-color:\s*var\(--border\)/,
  ]) {
    assert.match(css, selector, `Expected interactive control border var(--border) for ${selector}`)
  }

  // Blend rgba(r,g,b,a) over opaque background hex
  const blendRgba = (expr, bgHex) => {
    const m = expr.match(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([.\d]+)\s*\)/)
    if (!m) return expr.trim()
    const [r, g, b, a] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
    const [br, bg, bb] = parseHexColor(bgHex).map(v => v * 255)
    const toHex = n => Math.round(n).toString(16).padStart(2, '0')
    return `#${toHex(r * a + br * (1 - a))}${toHex(g * a + bg * (1 - a))}${toHex(b * a + bb * (1 - a))}`
  }

  const stageBlock = css.match(/\.stage\s*\{([\s\S]*?)\}/)?.[1] ?? ''
  const stageDarkBlock = css.match(/\.stage\.dark\s*\{([\s\S]*?)\}/)?.[1] ?? ''
  const stageToken = (block, name) => block.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1]?.trim() ?? ''

  const darkEdge = blendRgba(stageToken(stageDarkBlock, 'edge'), '#151c1a')
  assert.ok(contrastRatio(darkEdge, '#151c1a') >= 3.0, `.stage.dark --edge on #151c1a must be >= 3.0:1`)

  const lightGizmoBorder = blendRgba(stageToken(stageBlock, 'gizmo-border'), '#f3f4f1')
  assert.ok(contrastRatio(lightGizmoBorder, '#f3f4f1') >= 3.0, `.stage --gizmo-border on #f3f4f1 must be >= 3.0:1`)

  const darkGizmoBorder = blendRgba(stageToken(stageDarkBlock, 'gizmo-border'), '#151c1a')
  assert.ok(contrastRatio(darkGizmoBorder, '#151c1a') >= 3.0, `.stage.dark --gizmo-border on #151c1a must be >= 3.0:1`)
})

test('OrientationGizmo axis puck label colors meet WCAG AA >= 4.5:1 and index.html uses external boot.js', () => {
  const gizmoSrc = readFileSync(new URL('../src/ui/OrientationGizmo.tsx', import.meta.url), 'utf8')
  const puckColors = [...gizmoSrc.matchAll(/(?:color|shadeColor):\s*'(#[0-9a-fA-F]{6})'/g)].map(m => m[1])
  const gradStops = [...gizmoSrc.matchAll(/stopColor="(#[0-9a-fA-F]{6})"/g)].map(m => m[1])
  assert.ok(puckColors.length >= 12 && gradStops.length >= 6)
  for (const bg of [...puckColors, ...gradStops]) {
    const ratio = contrastRatio('#ffffff', bg)
    assert.ok(ratio >= 4.5, `Gizmo #ffffff label on ${bg} contrast ${ratio.toFixed(2)}:1 < 4.5:1`)
  }

  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  assert.ok(html.includes('src="./boot.js"'), 'index.html must load external ./boot.js')
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
    assert.ok(/\bsrc\s*=/.test(m[1]), `index.html must not contain inline <script>: ${m[0]}`)
  }
})

test('polyToLatex and bandWordToLatex handle invariants.ts and knotInfo.ts polynomial formats', () => {
  const { polyToLatex, bandWordToLatex, renderLatex } = MathFormulaModule

  assert.equal(polyToLatex('−t⁴ + t³ + t'), '-t^{4} + t^{3} + t')
  assert.equal(polyToLatex('t − 1 + t⁻¹'), 't - 1 + t^{-1}')
  assert.equal(polyToLatex('t^(3/2) + t^(-1/2)'), 't^{3/2} + t^{-1/2}')
  assert.equal(polyToLatex('t^3/2 + t^-1/2'), 't^{3/2} + t^{-1/2}')
  assert.equal(polyToLatex('t^-1 - 1 + t'), 't^{-1} - 1 + t')
  assert.equal(polyToLatex('t + t^3 - t^4'), 't + t^{3} - t^{4}')
  assert.equal(polyToLatex(''), '')

  // Every converted polynomial must render cleanly with KaTeX
  for (const raw of ['−t⁴ + t³ + t', 't^(3/2) + t^(-1/2)', 't^3/2 + t^-1/2', 't^-1 - 1 + t', '1']) {
    const res = renderLatex(polyToLatex(raw))
    assert.equal(res.ok, true, `Expected KaTeX to render "${raw}" -> "${polyToLatex(raw)}"`)
  }

  assert.equal(bandWordToLatex([]), '1')
  const bandTex = bandWordToLatex([
    { i: 1, j: 4, sign: 1 },
    { i: 2, j: 3, sign: -1 },
  ])
  assert.equal(bandTex, 'a_{1,4}\\,\\allowbreak -a_{2,3}')
  assert.equal(renderLatex(bandTex).ok, true)
})

test('renderLatex and <MathFormula /> render valid KaTeX and degrade safely on malformed/empty/oversized input', () => {
  const { MathFormula, renderLatex } = MathFormulaModule

  const okRes = renderLatex('2g(\\Sigma) = 2 \\times 1 - 1 - (-1)')
  assert.equal(okRes.ok, true)
  assert.ok(okRes.html.includes('class="katex"'))
  assert.ok(okRes.html.includes('<math'))

  const validMarkup = renderToStaticMarkup(
    React.createElement(MathFormula, { tex: '\\Delta(t) = t^{-1} - 1 + t' }),
  )
  assert.ok(validMarkup.includes('class="math-inline"'))
  assert.ok(validMarkup.includes('class="katex"'))
  assert.equal(validMarkup.includes('data-math-fallback="true"'), false)

  const blockMarkup = renderToStaticMarkup(
    React.createElement(MathFormula, { tex: 'c(\\Sigma) = 2g', displayMode: true }),
  )
  assert.ok(blockMarkup.includes('class="math-block"'))

  for (const badTex of ['', '   ', '\\invalidcommand{x', 'x'.repeat(8193)]) {
    const badRes = renderLatex(badTex)
    assert.equal(badRes.ok, false)
    const fallbackMarkup = renderToStaticMarkup(
      React.createElement(MathFormula, { tex: badTex, fallback: 'SAFE_FALLBACK' }),
    )
    assert.ok(fallbackMarkup.includes('data-math-fallback="true"'))
    assert.ok(fallbackMarkup.includes('SAFE_FALLBACK'))
  }
})

async function withMockEnv(overrides, fn) {
  const prev = new Map()
  for (const [k, v] of Object.entries(overrides)) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k))
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v })
  }
  try {
    return await fn()
  } finally {
    for (const [k, d] of prev) {
      if (d) Object.defineProperty(globalThis, k, d)
      else delete globalThis[k]
    }
  }
}

test('theme.ts handles mode cycling, localStorage errors, cross-tab storage, and non-destructive matchMedia changes', async () => {
  const {
    THEME_STORAGE_KEY,
    readThemeMode,
    setThemeMode,
    resolveTheme,
    nextThemeMode,
    subscribeTheme,
  } = ThemeModule

  assert.equal(nextThemeMode('system'), 'light')
  assert.equal(nextThemeMode('light'), 'dark')
  assert.equal(nextThemeMode('dark'), 'system')

  const store = new Map()
  const mockStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)) },
    removeItem: k => { store.delete(k) },
  }
  let metaContent = 'light dark'
  const mockMeta = { setAttribute: (_k, v) => { metaContent = v } }
  const mockDoc = {
    documentElement: { dataset: {} },
    querySelector: sel => (sel.includes('color-scheme') ? mockMeta : null),
  }
  let darkPref = false
  const winListeners = new Map()
  const mqListeners = new Set()
  const mockWindow = {
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, new Set())
      winListeners.get(ev).add(fn)
    },
    removeEventListener: (ev, fn) => winListeners.get(ev)?.delete(fn),
  }
  const mockMatchMedia = () => ({
    get matches() { return darkPref },
    addEventListener: (_ev, fn) => mqListeners.add(fn),
    removeEventListener: (_ev, fn) => mqListeners.delete(fn),
  })

  await withMockEnv(
    {
      localStorage: mockStorage,
      document: mockDoc,
      window: mockWindow,
      matchMedia: mockMatchMedia,
    },
    () => {
      assert.equal(readThemeMode(), 'system')
      assert.equal(resolveTheme('system'), 'light')

      const events = []
      const unsub = subscribeTheme((mode, resolved) => events.push({ mode, resolved }))

      // Pin dark
      const r1 = setThemeMode('dark')
      assert.equal(r1.persisted, true)
      assert.equal(r1.resolved, 'dark')
      assert.equal(store.get(THEME_STORAGE_KEY), 'dark')
      assert.equal(metaContent, 'dark')
      assert.equal(mockDoc.documentElement.dataset.theme, 'dark')

      // OS switches to dark and back to light -> explicit 'dark' pin MUST remain intact
      darkPref = true
      for (const fn of mqListeners) fn({ matches: true })
      assert.equal(readThemeMode(), 'dark')
      assert.equal(store.get(THEME_STORAGE_KEY), 'dark')

      darkPref = false
      for (const fn of mqListeners) fn({ matches: false })
      assert.equal(readThemeMode(), 'dark')

      // Cross-tab storage update back to system (key removed)
      store.delete(THEME_STORAGE_KEY)
      for (const fn of winListeners.get('storage') ?? []) fn({ key: THEME_STORAGE_KEY })
      assert.equal(readThemeMode(), 'system')
      assert.equal(metaContent, 'light dark')
      assert.equal(mockDoc.documentElement.dataset.theme, undefined)
      assert.equal(events.at(-1)?.mode, 'system')
      assert.equal(events.at(-1)?.resolved, 'light')

      unsub()
    },
  )

  // Throwing localStorage must never crash readThemeMode or setThemeMode
  const throwingStorage = {
    getItem: () => { throw new Error('SecurityError') },
    setItem: () => { throw new Error('QuotaExceededError') },
    removeItem: () => { throw new Error('SecurityError') },
  }
  await withMockEnv(
    { localStorage: throwingStorage, document: mockDoc, matchMedia: mockMatchMedia },
    () => {
      assert.equal(readThemeMode(), 'system')
      const res = setThemeMode('light')
      assert.equal(res.persisted, false)
      assert.equal(res.resolved, 'light')
      assert.equal(metaContent, 'light')
    },
  )
})
