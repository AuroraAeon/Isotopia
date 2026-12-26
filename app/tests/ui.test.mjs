import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { parse, surface, code, BraidError } from '../src/math/braid.ts'
import { reduceBands } from '../src/math/reduce.ts'
import { build, defaults } from '../src/mesh/model.ts'

let server
let Diagram, Library, Torus, knots, readProject, torus, example, ShapePanel, MathPanel, TitleBar

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  ;({ Diagram, Library, Torus } = await server.ssrLoadModule('/src/ui/Controls.tsx'))
  ;({ knots, readProject, torus, example } = await server.ssrLoadModule('/src/ui/data.ts'))
  ;({ ShapePanel } = await server.ssrLoadModule('/src/ui/Panels.tsx'))
  ;({ MathPanel } = await server.ssrLoadModule('/src/ui/MathPanel.tsx'))
  ;({ TitleBar } = await server.ssrLoadModule('/src/ui/TitleBar.tsx'))
})

after(async () => {
  await server?.close()
})

const t = (en) => en

// Independent 3D boundary crossing sign projector with R-I/R-II simplification (matches embedding.test.mjs)
const projAngles = Array.from({ length: 4 }, (_, i) => [
  Math.sin(i * 8 + 0.231) * 1.11,
  Math.cos(i * 4.864 + 0.123) * 0.625,
])

function projectSigns(model) {
  let best = null
  for (const [p, q] of projAngles) {
    const curves = model.loops.map((loop) =>
      Array.from(loop, (i) => {
        const [x, y, z] = model.positions.subarray(3 * i, 3 * i + 3)
        return [y - p * x, z - q * x, x]
      }),
    )
    const seg = []
    let events = curves.map(() => [])
    const crossings = []
    let ok = true
    for (let l = 0; l < curves.length && ok; l++) {
      const pts = curves[l]
      for (let j = 0; j < pts.length && ok; j++) {
        const [x, y, z] = pts[j]
        const [u, v, w] = pts[(j + 1) % pts.length]
        const a = u - x, b = v - y, c = w - z
        for (const e of seg) {
          if (e.l === l && (j - e.j === 1 || j - e.j === pts.length - 1)) continue
          const det = a * e.b - b * e.a
          if (Math.abs(det) < 1e-14) {
            if (Math.abs((e.x - x) * b - (e.y - y) * a) < 1e-12) { ok = false; break }
            continue
          }
          const dx = e.x - x, dy = e.y - y
          const s = (dx * e.b - dy * e.a) / det
          const f = (dx * b - dy * a) / det
          if (s < 0 || s > 1 || f < 0 || f > 1) continue
          if (Math.min(s, f, 1 - s, 1 - f) < 1e-8) { ok = false; break }
          const d = z + c * s - e.z - e.c * f
          if (Math.abs(d) < 1e-8) { ok = false; break }
          const sign = -Math.sign(det * d)
          const id = crossings.length
          events[l].push({ id, over: d > 0, t: j + s })
          events[e.l].push({ id, over: d < 0, t: e.j + f })
          crossings.push({ sign })
        }
        seg.push({ l, j, x, y, z, a, b, c })
      }
    }
    if (!ok) continue
    for (const a of events) {
      a.sort((x, y) => x.t - y.t)
      if (a.some((e, j) => j > 0 && e.t - a[j - 1].t < 1e-8)) { ok = false; break }
    }
    if (!ok) continue
    while (true) {
      const pairs = new Set(), del = new Set()
      search: for (const loop of events) {
        for (let k = 0; k < loop.length; k++) {
          const a = loop[k], b = loop[(k + 1) % loop.length]
          if (a.id === b.id) { del.add(a.id); break search }
          if (a.over !== b.over || crossings[a.id].sign === crossings[b.id].sign) continue
          const key = Math.min(a.id, b.id) * crossings.length + Math.max(a.id, b.id)
          if (pairs.has(key * 2 + Number(!a.over))) { del.add(a.id); del.add(b.id); break search }
          pairs.add(key * 2 + Number(a.over))
        }
      }
      if (!del.size) break
      events = events.map((loop) => loop.filter((e) => !del.has(e.id)))
    }
    const ids = [...new Set(events.flat().map((e) => e.id))]
    const signs = ids.map((i) => crossings[i].sign)
    if (!best || signs.length < best.length) best = signs
  }
  assert.ok(best, 'no generic projection found')
  return best
}

function parseDiagramGroups(html) {
  const groups = []
  const gRe = /<g\b([^>]*data-band-index=[^>]*)>([\s\S]*?)<\/g>/g
  for (const m of html.matchAll(gRe)) {
    const attrs = m[1]
    const attr = (name) => {
      const am = attrs.match(new RegExp(name + '="([^"]*)"'))
      return am ? am[1] : null
    }
    const paths = [...m[2].matchAll(/<path\b([^>]*?)(?:\/>|><\/path>)/g)].map((pm) => {
      const pa = pm[1]
      const d = pa.match(/d="([^"]*)"/)?.[1] ?? ''
      const stroke = pa.match(/stroke="([^"]*)"/)?.[1] ?? ''
      return { d, stroke }
    })
    const text = m[2].match(/<text\b[^>]*>([^<]*)<\/text>/)?.[1] ?? null
    groups.push({
      index: Number(attr('data-band-index')),
      i: Number(attr('data-band-i')),
      j: Number(attr('data-band-j')),
      sign: attr('data-sign'),
      over: attr('data-over'),
      paths,
      text,
    })
  }
  const pickers = [...html.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)].map((bm) => {
    const ba = bm[1]
    return {
      label: bm[2],
      ariaLabel: ba.match(/aria-label="([^"]*)"/)?.[1] ?? '',
      disabled: ba.includes('aria-disabled="true"'),
      readonly: ba.includes('data-readonly="true"'),
    }
  })
  return { groups, pickers }
}

function curveDirection(d) {
  const m = d.match(/^M0\s+([-\d.]+)\s+C[\d.\s-]+?\s+([-\d.]+)$/)
  if (!m) return null
  const yStart = Number(m[1]), yEnd = Number(m[2])
  // In SVG coordinates y increases downward: rising lane i->j goes from larger y to smaller y
  return yStart > yEnd ? 'rising' : yStart < yEnd ? 'falling' : 'flat'
}

test('Diagram over/under SVG geometry and picker labels match 3D boundary crossing signs', () => {
  for (const [word, expectedSigns] of [
    ['AAA', [1, 1, 1]],
    ['aaa', [-1, -1, -1]],
    ['AbAb', [1, -1, 1, -1]],
  ]) {
    const b = parse(word)
    const proj = projectSigns(build(b, defaults))
    // Compare 3D projection crossing signs against braid crossings
    const posCount3d = proj.filter((s) => s > 0).length
    const negCount3d = proj.filter((s) => s < 0).length
    const posExpected = expectedSigns.filter((s) => s > 0).length
    const negExpected = expectedSigns.filter((s) => s < 0).length
    assert.equal(posCount3d, posExpected, `${word}: 3D positive crossing count`)
    assert.equal(negCount3d, negExpected, `${word}: 3D negative crossing count`)
    if (word === 'AAA') assert.deepEqual(proj, [1, 1, 1])
    if (word === 'aaa') assert.deepEqual(proj, [-1, -1, -1])

    const html = renderToStaticMarkup(
      React.createElement(Diagram, { b, t, flip: () => {}, select: () => {} }),
    )
    const { groups, pickers } = parseDiagramGroups(html)
    assert.equal(groups.length, expectedSigns.length)
    assert.equal(pickers.length, expectedSigns.length)

    for (let idx = 0; idx < expectedSigns.length; idx++) {
      const s = expectedSigns[idx]
      const g = groups[idx]
      assert.equal(g.sign, s > 0 ? '+' : '-')
      assert.equal(g.over, s > 0 ? 'rising' : 'falling')
      // Over-strand must be drawn last with stroke="var(--accent)" preceded by panel halo
      const overPath = g.paths.at(-1)
      const haloPath = g.paths.at(-2)
      const underPath = g.paths.at(-3)
      assert.equal(overPath.stroke, 'var(--accent)')
      assert.equal(haloPath.stroke, 'var(--panel)')
      assert.equal(curveDirection(overPath.d), s > 0 ? 'rising' : 'falling')
      assert.equal(curveDirection(underPath.d), s > 0 ? 'falling' : 'rising')
      assert.equal(pickers[idx].disabled, false)
      assert.equal(pickers[idx].readonly, false)
    }
  }

  // Multi-twist bands A3 and a2
  for (const [word, badge, sign, over, parityLabel] of [
    ['A3', '+3', '+', 'rising', 'odd half-twists'],
    ['a2', '−2', '-', 'falling', 'even half-twists'],
  ]) {
    const b = parse(word)
    const html = renderToStaticMarkup(
      React.createElement(Diagram, { b, t, flip: () => {}, select: () => {} }),
    )
    const { groups, pickers } = parseDiagramGroups(html)
    assert.equal(groups.length, 1)
    assert.equal(groups[0].sign, sign)
    assert.equal(groups[0].over, over)
    assert.equal(groups[0].text, badge)
    assert.equal(pickers[0].label, word)
    assert.ok(pickers[0].ariaLabel.includes(parityLabel), `${word}: aria-label includes ${parityLabel}`)
  }
})

test('Diagram reduced cross-disk bands disable flip and render a(i,j)/−a(i,j) read-only labels', () => {
  const k9 = knots.find((k) => k.id === '9_35')
  const b = parse(k9.word)
  const alt = reduceBands(b.generators, b.n, k9.genus)
  const bands = alt.bands.map((x) => ({ i: x.i, j: x.j, twist: x.sign }))
  // Add a negative cross-disk case too
  const mixedBands = [
    ...bands.slice(0, 5),
    { i: 1, j: 4, twist: -1 },
  ]
  let flipped = 0
  const html = renderToStaticMarkup(
    React.createElement(Diagram, {
      b,
      bands: mixedBands,
      reduced: true,
      t,
      flip: () => { flipped++ },
      select: () => {},
    }),
  )
  assert.ok(html.includes('data-reduced="true"'))
  const { groups, pickers } = parseDiagramGroups(html)
  assert.equal(groups.length, 6)
  assert.equal(pickers.length, 6)
  for (let i = 0; i < pickers.length; i++) {
    const band = mixedBands[i]
    const expectedLabel = (band.twist < 0 ? '−' : '') + `a(${band.i},${band.j})`
    assert.equal(pickers[i].disabled, true)
    assert.equal(pickers[i].readonly, true)
    assert.equal(pickers[i].label, expectedLabel)
  }
  assert.equal(flipped, 0)
  // Confirm code() refuses cross-disk bands
  assert.throws(() => code(mixedBands, b.n), /long band/)
})

test('readProject rejects malformed, oversized, out-of-range, and prototype-polluting payloads', () => {
  const round = readProject(JSON.stringify(example))
  assert.deepEqual(round, example)

  // Oversized > 256 KiB
  assert.throws(() => readProject(' '.repeat(262145)), /256 KiB/)
  // Malformed JSON
  assert.throws(() => readProject('{not-json'))
  // Wrong root shapes / versions
  for (const bad of [
    'null',
    '[]',
    JSON.stringify({ ...example, version: 2 }),
    JSON.stringify({ ...example, raw: 123 }),
    JSON.stringify({ ...example, reduced: 'true' }),
    JSON.stringify({ ...example, look: { ...example.look, front: 'red' } }),
    JSON.stringify({ ...example, look: { ...example.look, surface: false, boundary: false, wire: false } }),
    JSON.stringify({ ...example, shape: { ...example.shape, layout: 'Spiral' } }),
    JSON.stringify({ ...example, shape: { ...example.shape, resolution: 2.5 } }),
    JSON.stringify({ ...example, shape: { ...example.shape, width: 5 } }),
  ]) {
    assert.throws(() => readProject(bad))
  }

  // Prototype-polluting payloads must fail or never mutate Object.prototype
  delete Object.prototype.polluted
  const protoTop = '{"version":1,"raw":"AbAb","reduced":false,"__proto__":{"polluted":true},"look":' +
    JSON.stringify(example.look) + ',"shape":' + JSON.stringify(example.shape) + '}'
  const resTop = readProject(protoTop)
  assert.equal(({}).polluted, undefined)
  assert.equal(Object.hasOwn(resTop, '__proto__'), false)

  // Missing own property in look (even if present on Object.prototype) must still be rejected
  const missingKeyLook = { ...example.look }
  delete missingKeyLook.front
  assert.throws(() => readProject(JSON.stringify({ ...example, look: missingKeyLook })))
  assert.throws(() => readProject('{"version":1,"raw":"AbAb","reduced":false,"look":{"__proto__":{"front":"#123456"}},"shape":' + JSON.stringify(example.shape) + '}'))

  // Backward compatibility: v0.2/v0.3 projects missing optional transition fields fill defaults
  const legacyLook = { ...example.look }
  delete legacyLook.transitions
  delete legacyLook.dissolveSpeed
  delete legacyLook.flightSpeed
  delete legacyLook.settleSpeed
  const loadedLegacy = readProject(JSON.stringify({ ...example, look: legacyLook }))
  assert.equal(loadedLegacy.look.transitions, true)
  assert.equal(loadedLegacy.look.dissolveSpeed, 1)
  assert.equal(loadedLegacy.look.flightSpeed, 1)
  assert.equal(loadedLegacy.look.settleSpeed, 1)

  // Custom valid transition settings round-trip cleanly
  const customLook = { ...example.look, transitions: false, dissolveSpeed: 0.25, flightSpeed: 2, settleSpeed: 4 }
  const loadedCustom = readProject(JSON.stringify({ ...example, look: customLook }))
  assert.equal(loadedCustom.look.transitions, false)
  assert.equal(loadedCustom.look.dissolveSpeed, 0.25)
  assert.equal(loadedCustom.look.flightSpeed, 2)
  assert.equal(loadedCustom.look.settleSpeed, 4)

  // Invalid/out-of-range optional transition fields are strictly rejected
  for (const patch of [
    { dissolveSpeed: 0 },
    { dissolveSpeed: 5 },
    { flightSpeed: 0.1 },
    { settleSpeed: -1 },
    { transitions: 'yes' },
  ]) {
    assert.throws(() => readProject(JSON.stringify({ ...example, look: { ...example.look, ...patch } })))
  }

  // Prototype-injected optional transition keys are ignored and default values restored
  const protoOptional = '{"version":1,"raw":"AbAb","reduced":false,"look":' +
    JSON.stringify(legacyLook).slice(0, -1) + ',"__proto__":{"dissolveSpeed":99,"transitions":false}},"shape":' +
    JSON.stringify(example.shape) + '}'
  const loadedProtoOptional = readProject(protoOptional)
  assert.equal(loadedProtoOptional.look.transitions, true)
  assert.equal(loadedProtoOptional.look.dissolveSpeed, 1)

  // Legacy 'Tapered' layout migrates cleanly to 'Disk-band'
  const legacyTapered = { ...example, shape: { ...example.shape, layout: 'Tapered' } }
  const migrated = readProject(JSON.stringify(legacyTapered))
  assert.equal(migrated.shape.layout, 'Disk-band')
})

test('ShapePanel removes layout-tag subtitles and renders Disk-Band / 双圆盘 + 辫', () => {
  const htmlEn = renderToStaticMarkup(
    React.createElement(ShapePanel, { t: en => en, s: defaults, set: () => {} }),
  )
  assert.equal(htmlEn.includes('layout-tag'), false, 'ShapePanel must have zero .layout-tag subtitles')
  assert.ok(htmlEn.includes('Disk-Band'), 'English ShapePanel renders Disk-Band')
  assert.equal(htmlEn.includes('Tapered'), false, 'ShapePanel must not render legacy Tapered label')

  const htmlZh = renderToStaticMarkup(
    React.createElement(ShapePanel, { t: (_en, zh) => zh, s: { ...defaults, layout: 'Disk-band' }, set: () => {} }),
  )
  assert.equal(htmlZh.includes('layout-tag'), false)
  assert.ok(htmlZh.includes('双圆盘 + 辫'), 'Chinese ShapePanel renders 双圆盘 + 辫')
})

test('MathPanel, Library, and Torus render KaTeX without fallback or plain-text math', () => {
  const b = parse('AAA')
  const g = build(b, defaults)
  const alt = reduceBands(b.generators, b.n, 1)
  const inv = {
    alexander: 't − 1 + t⁻¹',
    determinant: '3',
    span: 2,
    coefficients: ['1', '-1', '1'],
    jones: 't + t³ − t⁴',
    jonesDegree: 4,
    projectionLowerBound: 3,
    computeMs: 0.42,
  }
  const mathHtml = renderToStaticMarkup(
    React.createElement(MathPanel, {
      b,
      built: { g, alt },
      inv,
      t: en => en,
      change: () => {},
      reduced: true,
      retry: () => {},
      fileName: 'trefoil',
    }),
  )
  assert.ok(mathHtml.includes('class="katex"'), 'MathPanel must render KaTeX HTML')
  assert.equal(mathHtml.includes('data-math-fallback="true"'), false, 'MathPanel must have zero math fallbacks')
  assert.equal(mathHtml.includes('2g(Σ) ='), false, 'MathPanel must not render plain-text Euler formula')
  assert.equal(mathHtml.includes('Δ(t) ='), false, 'MathPanel must not render plain-text Alexander label')

  const torusHtml = renderToStaticMarkup(
    React.createElement(Torus, { t: en => en, load: () => {} }),
  )
  assert.ok(torusHtml.includes('class="katex"'), 'Torus must render p and q with KaTeX')
  assert.equal(torusHtml.includes('data-math-fallback="true"'), false)

  const libHtml = renderToStaticMarkup(
    React.createElement(Library, { t: en => en, active: 'AAA', load: () => {} }),
  )
  assert.ok(libHtml.includes('class="katex"'), 'Library must render g(K) and g(Σ) with KaTeX')
  assert.equal(libHtml.includes('data-math-fallback="true"'), false)

  const tbHtml = renderToStaticMarkup(
    React.createElement(TitleBar, {
      t: en => en,
      cn: false,
      isDesktop: false,
      windowState: { maximized: false, fullscreen: false },
      sidebarOpen: true,
      onToggleSidebar: () => {},
      canUndo: false,
      canRedo: false,
      onUndo: () => {},
      onRedo: () => {},
      storage: true,
      themeMode: 'dark',
      resolvedTheme: 'dark',
      onCycleTheme: () => {},
      onToggleLang: () => {},
      onOpenHelp: () => {},
      onOpenProject: () => {},
      canExport: true,
      onOpenExport: () => {},
    }),
  )
  assert.ok(tbHtml.includes('data-theme-mode="dark"'), 'TitleBar renders theme toggle with data-theme-mode')
})

test('torus() bounds and parse() extreme/invalid inputs including exact character offsets', () => {
  assert.equal(torus(2, 3), 'AAA')
  assert.equal(torus(2, -3), 'aaa')
  assert.equal(torus(3, 2), 'ABAB')
  assert.equal(torus(1, 5), '')
  for (const [p, q] of [[0, 2], [28, 1], [1.5, 2], [2, 0], [2, 4097], [2, -4097], [3, 2049], [2, 2.5]]) {
    assert.throws(() => torus(p, q))
  }

  // Extreme valid parse inputs
  const empty = parse('')
  assert.equal(empty.n, 1)
  assert.equal(empty.bands.length, 0)
  assert.equal(empty.genus, 0)

  const cancelling = parse('Aa')
  assert.equal(cancelling.n, 2)
  assert.equal(cancelling.bands.length, 2)
  assert.equal(cancelling.count, 2)
  assert.equal(cancelling.genus, 0)

  // Exact 65,536-char boundary
  const maxStr = ' '.repeat(65532) + 'AbAb'
  assert.equal(maxStr.length, 65536)
  assert.equal(parse(maxStr).word, 'AbAb')
  assert.throws(
    () => parse(' '.repeat(65533) + 'AbAb'),
    (e) => e instanceof BraidError && e.kind === 'syntax' && e.offset === 0,
  )

  // > 4,096 twists
  assert.throws(
    () => parse('A'.repeat(4097)),
    (e) => e instanceof BraidError && e.kind === 'semantic' && e.offset === 4096,
  )
  assert.throws(
    () => parse('A4097'),
    (e) => e instanceof BraidError && e.kind === 'semantic' && e.offset === 1,
  )

  // Mixed parity exact character offset
  assert.throws(
    () => parse('A A2'),
    (e) => e instanceof BraidError && e.kind === 'semantic' && e.offset === 2,
  )
  assert.throws(
    () => parse('a b2 B'),
    (e) => e instanceof BraidError && e.kind === 'semantic' && e.offset === 5,
  )

  // Syntax error exact character offset
  assert.throws(
    () => parse('Ab?b'),
    (e) => e instanceof BraidError && e.kind === 'syntax' && e.offset === 2,
  )

  // Non-orientable cycle exact bandIndex / offset in surface()
  assert.throws(
    () => surface(3, [
      { i: 1, j: 2, twist: 1 },
      { i: 2, j: 3, twist: 1 },
      { i: 1, j: 3, twist: 2 },
    ]),
    (e) => e instanceof BraidError && e.kind === 'topology' && e.bandIndex === 1 && e.offset === 1,
  )
})
