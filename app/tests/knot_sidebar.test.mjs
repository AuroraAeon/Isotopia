import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import catalog from '../src/catalog.json' with { type: 'json' }

let server
let knotFilter
let favorites
let knotInfo
let KnotSidebar

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  knotFilter = await server.ssrLoadModule('/src/ui/knotFilter.ts')
  favorites = await server.ssrLoadModule('/src/ui/favorites.ts')
  knotInfo = await server.ssrLoadModule('/src/ui/knotInfo.ts')
  ;({ KnotSidebar } = await server.ssrLoadModule('/src/ui/KnotSidebar.tsx'))
})

after(async () => {
  await server?.close()
})

function createMockStorage({ quotaAfterWrites = Infinity, throwOnGet = false } = {}) {
  const map = new Map()
  let writes = 0
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    key(i) {
      return [...map.keys()][i] ?? null
    },
    getItem(k) {
      if (throwOnGet) throw new Error('SecurityError: storage disabled')
      return map.has(k) ? map.get(k) : null
    },
    setItem(k, v) {
      if (writes >= quotaAfterWrites) {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      writes += 1
      map.set(k, String(v))
    },
    removeItem(k) {
      map.delete(k)
    },
    _dump() {
      return map
    },
  }
}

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
      if (desc) {
        Object.defineProperty(globalThis, key, desc)
      } else {
        delete globalThis[key]
      }
    }
  }
}

function makeSampleKnotInfoHtml(knotId, overrides = {}) {
  const fields = {
    name: knotId,
    dt_name: '3a_1',
    dt_notation: '4 6 2',
    alternating: 'Y',
    fibered: 'Y',
    crossing_number: knotId.split('_')[0],
    three_genus: '1',
    smooth_four_genus: '1',
    unknotting_number: '1',
    bridge_index: '2',
    braid_index: '2',
    braid_length: '3',
    braid_notation: '{1, 1, 1}',
    signature: '&minus;2',
    determinant: '3',
    alexander_polynomial: 't<sup>-1</sup> - 1 + t',
    jones_polynomial: 't + t<sup>3</sup> - t<sup>4</sup>',
    symmetry_type: 'Reversible, Chiral',
    geometric_type: 'Torus (2, 3)',
    ...overrides,
  }
  const rows = Object.entries(fields)
    .map(([k, v]) => `<!-- ${k} --><tr class="result"><td>${k}:</td><td>${v}</td></tr>`)
    .join('\n')
  return `<!DOCTYPE html><html><body><table>${rows}</table></body></html>`
}

// ---------------------------------------------------------------------------
// 1. knotFilter.ts
// ---------------------------------------------------------------------------

test('CATALOG_ITEMS deduplicates prime presets and assigns canonical keys and knotInfoIds', () => {
  const {
    CATALOG_ITEMS,
    findCatalogItemByKey,
    findCatalogItemByWord,
    findCatalogItemByKnotInfoId,
  } = knotFilter

  assert.equal(catalog.knots.length, 249)
  assert.equal(catalog.presets.length, 18)
  // 249 prime knots + 10 non-prime presets (8 presets overlap prime knots by word)
  assert.equal(CATALOG_ITEMS.length, 259)

  const primeCount = CATALOG_ITEMS.filter(item => item.isPrime).length
  const presetCount = CATALOG_ITEMS.filter(item => item.isPreset).length
  const nonPrimePresetCount = CATALOG_ITEMS.filter(item => !item.isPrime && item.isPreset).length
  assert.equal(primeCount, 249)
  assert.equal(presetCount, 18)
  assert.equal(nonPrimePresetCount, 10)

  const keys = CATALOG_ITEMS.map(item => item.key)
  assert.equal(new Set(keys).size, 259, 'all catalog item keys must be unique')
  assert.ok(keys.every(k => k.length > 0), 'every catalog key must be non-empty')

  const trefoil = findCatalogItemByKey('3_1')
  assert.ok(trefoil)
  assert.equal(trefoil.isPrime, true)
  assert.equal(trefoil.isPreset, true)
  assert.equal(trefoil.knotInfoId, '3_1')
  assert.equal(trefoil.presetLabel, 'Trefoil')

  const fig8 = findCatalogItemByKey('4_1')
  assert.ok(fig8)
  assert.equal(fig8.isPrime, true)
  assert.equal(fig8.isPreset, true)
  assert.equal(fig8.knotInfoId, '4_1')

  const unknot = findCatalogItemByKey('preset:Unknot')
  assert.ok(unknot)
  assert.equal(unknot.isPrime, false)
  assert.equal(unknot.isPreset, true)
  assert.equal(unknot.word, '')
  assert.equal(unknot.knotInfoId, '0_1')
  assert.equal(findCatalogItemByKnotInfoId('0_1')?.key, 'preset:Unknot')

  const twoRings = findCatalogItemByKey('preset:Two rings')
  assert.ok(twoRings)
  assert.equal(twoRings.isPrime, false)
  assert.equal(twoRings.isPreset, true)
  assert.equal(twoRings.knotInfoId, null)
  assert.equal(twoRings.isKnot, false)

  for (const item of CATALOG_ITEMS) {
    if (item.isPrime) {
      assert.equal(item.key, item.id)
      assert.equal(item.knotInfoId, item.id)
    } else if (item.word === '') {
      assert.equal(item.key, 'preset:Unknot')
      assert.equal(item.knotInfoId, '0_1')
    } else {
      assert.ok(item.key.startsWith('preset:'), `unexpected key ${item.key}`)
      assert.equal(item.knotInfoId, null)
    }
  }

  assert.equal(findCatalogItemByWord('AAA')?.key, '3_1')
  assert.equal(findCatalogItemByKnotInfoId('9_35')?.key, '9_35')
})

test('filterKnotCatalog handles search, collection, crossings, genus, topology, braidClass, strands, and combinations', () => {
  const {
    CATALOG_ITEMS,
    DEFAULT_KNOT_FILTER,
    filterKnotCatalog,
    countActiveFacets,
  } = knotFilter

  assert.equal(countActiveFacets(DEFAULT_KNOT_FILTER), 0)
  assert.equal(filterKnotCatalog(CATALOG_ITEMS, DEFAULT_KNOT_FILTER).length, 259)

  // Search by id, alias, English/Chinese name, braid word, DT code
  assert.ok(
    filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, query: '9_35' }).some(x => x.key === '9_35'),
  )
  assert.ok(
    filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, query: '9a_40' }).some(x => x.key === '9_35'),
  )
  assert.ok(
    filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, query: 'Trefoil' }).some(x => x.key === '3_1'),
  )
  assert.ok(
    filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, query: '三叶结' }).some(x => x.key === '3_1'),
  )
  assert.ok(
    filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, query: 'AbAb' }).some(x => x.key === '4_1'),
  )
  const k61 = CATALOG_ITEMS.find(x => x.key === '6_1')
  assert.ok(k61?.dt)
  assert.ok(
    filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, query: k61.dt.join(' ') }).some(x => x.key === '6_1'),
  )

  // Collections
  const presetsOnly = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, collection: 'presets' })
  assert.equal(presetsOnly.length, 18)
  for (let i = 1; i < presetsOnly.length; i++) {
    assert.ok(presetsOnly[i - 1].presetOrder < presetsOnly[i].presetOrder, 'presets sorted in presetOrder')
  }

  const primeOnly = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, collection: 'prime' })
  assert.equal(primeOnly.length, 249)
  assert.ok(primeOnly.every(x => x.isPrime))

  const lib = {
    version: 1,
    favorites: ['3_1', 'preset:Two rings'],
    groups: [{ id: 'grp_1', name: 'Torus', items: ['3_1', '5_1', '7_1'], createdAt: 100 }],
  }
  const favs = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, collection: 'favorites' }, lib)
  assert.deepEqual(favs.map(x => x.key), ['3_1', 'preset:Two rings'])

  const grp = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, collection: { groupId: 'grp_1' } }, lib)
  assert.deepEqual(grp.map(x => x.key), ['3_1', '5_1', '7_1'])

  // Crossings 0-2..10
  const lowCrossings = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, crossings: '0-2' })
  assert.deepEqual(
    lowCrossings.map(x => x.key),
    ['preset:Unknot', 'preset:Two rings', 'preset:Hopf ring'],
  )
  for (const c of ['3', '4', '5', '6', '7', '8', '9', '10']) {
    const matches = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, crossings: c })
    assert.ok(matches.length > 0, `crossings=${c} has matches`)
    assert.ok(matches.every(x => x.crossingNumber === Number(c)))
  }

  // Genus 0..4
  for (const g of ['0', '1', '2', '3', '4']) {
    const matches = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, genus: g })
    assert.ok(matches.length > 0, `genus=${g} has matches`)
    assert.ok(matches.every(x => x.genus === Number(g)))
  }

  // Topology
  const knotsOnly = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, topology: 'knot' })
  const linksOnly = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, topology: 'link' })
  assert.ok(knotsOnly.every(x => x.isKnot))
  assert.ok(linksOnly.length > 0 && linksOnly.every(x => !x.isKnot))
  assert.equal(knotsOnly.length + linksOnly.length, 259)

  const altOnly = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, topology: 'alternating' })
  const nonAltOnly = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, topology: 'non-alternating' })
  assert.ok(altOnly.length > 0 && altOnly.every(x => x.alternating === true))
  assert.ok(nonAltOnly.length > 0 && nonAltOnly.every(x => x.alternating === false))
  assert.equal(altOnly.length + nonAltOnly.length, 249)

  // Braid class
  const pos = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, braidClass: 'positive' })
  const hom = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, braidClass: 'homogeneous' })
  assert.ok(pos.length > 0 && pos.every(x => x.positive))
  assert.ok(hom.length >= pos.length && hom.every(x => x.homogeneous))

  // Strands
  for (const [bucket, pred] of [
    ['1-2', n => n <= 2],
    ['3', n => n === 3],
    ['4', n => n === 4],
    ['5+', n => n >= 5],
  ]) {
    const res = filterKnotCatalog(CATALOG_ITEMS, { ...DEFAULT_KNOT_FILTER, strands: bucket })
    assert.ok(res.length > 0, `strands=${bucket} has matches`)
    assert.ok(res.every(x => pred(x.strands)))
  }

  // Multi-faceted combination
  const combinedFilter = {
    query: '9_',
    collection: 'prime',
    crossings: '9',
    genus: '2',
    topology: 'non-alternating',
    braidClass: 'homogeneous',
    strands: '4',
  }
  assert.equal(countActiveFacets(combinedFilter), 7)
  const combined = filterKnotCatalog(CATALOG_ITEMS, combinedFilter)
  assert.ok(
    combined.every(
      x =>
        x.isPrime &&
        x.crossingNumber === 9 &&
        x.genus === 2 &&
        x.alternating === false &&
        x.homogeneous &&
        x.strands === 4,
    ),
  )
})

// ---------------------------------------------------------------------------
// 2. favorites.ts
// ---------------------------------------------------------------------------

test('favorites & groups CRUD and localStorage persistence round-trip', async () => {
  const storage = createMockStorage()
  await withMockGlobals({ localStorage: storage }, () => {
    const init = favorites.readLibraryStore()
    assert.equal(init.persisted, true)
    assert.deepEqual(init.store, { version: 1, favorites: [], groups: [] })

    const f1 = favorites.toggleFavorite('3_1')
    assert.equal(f1.persisted, true)
    assert.equal(favorites.isFavorite(f1.store, '3_1'), true)

    const f2 = favorites.toggleFavorite('preset:Two rings')
    assert.deepEqual(f2.store.favorites, ['3_1', 'preset:Two rings'])

    const created = favorites.createGroup('  Fibered Knots  ')
    assert.equal(created.persisted, true)
    assert.ok(created.group)
    assert.equal(created.group.name, 'Fibered Knots')

    const added1 = favorites.toggleGroupMember(created.group.id, '3_1')
    const added2 = favorites.toggleGroupMember(created.group.id, 'preset:Unknot')
    assert.deepEqual(added2.store.groups[0].items, ['3_1', 'preset:Unknot'])
    assert.equal(added1.persisted, true)

    const renamed = favorites.renameGroup(created.group.id, 'Torus & Unknot')
    assert.equal(renamed.persisted, true)
    assert.equal(renamed.store.groups[0].name, 'Torus & Unknot')

    // Full round-trip reload from mock localStorage
    const reloaded = favorites.readLibraryStore()
    assert.equal(reloaded.persisted, true)
    assert.deepEqual(reloaded.store.favorites, ['3_1', 'preset:Two rings'])
    assert.equal(reloaded.store.groups.length, 1)
    assert.equal(reloaded.store.groups[0].name, 'Torus & Unknot')
    assert.deepEqual(reloaded.store.groups[0].items, ['3_1', 'preset:Unknot'])

    // Toggle off favorite and group member, then delete group
    const removedMember = favorites.toggleGroupMember(created.group.id, '3_1')
    assert.deepEqual(removedMember.store.groups[0].items, ['preset:Unknot'])

    const unfav = favorites.toggleFavorite('3_1')
    assert.equal(favorites.isFavorite(unfav.store, '3_1'), false)

    const deleted = favorites.deleteGroup(created.group.id)
    assert.equal(deleted.persisted, true)
    assert.equal(deleted.store.groups.length, 0)
  })
})

test('favorites.ts rejects prototype pollution, invalid/oversize payloads, and handles QuotaExceededError cleanly', async () => {
  delete Object.prototype.polluted

  for (const badPayload of [
    '{bad-json',
    'null',
    '[]',
    JSON.stringify({ version: 2, favorites: [], groups: [] }),
    JSON.stringify({ version: 1, favorites: ['__proto__'], groups: [] }),
    JSON.stringify({ version: 1, favorites: ['constructor'], groups: [] }),
    JSON.stringify({ version: 1, favorites: ['prototype'], groups: [] }),
    JSON.stringify({ version: 1, favorites: [123], groups: [] }),
    '{"version":1,"favorites":[],"groups":[],"__proto__":{"polluted":true}}',
    '{"version":1,"favorites":[],"groups":[],"constructor":{"polluted":true}}',
    '{"version":1,"favorites":[],"groups":[{"id":"g1","name":"ok","items":[],"createdAt":1,"__proto__":{"polluted":true}}]}',
    JSON.stringify({
      version: 1,
      favorites: [],
      groups: [{ id: 'prototype', name: 'bad', items: [], createdAt: 1 }],
    }),
    JSON.stringify({
      version: 1,
      favorites: [],
      groups: [{ id: 'g1', name: '   ', items: [], createdAt: 1 }],
    }),
    JSON.stringify({
      version: 1,
      favorites: [],
      groups: [{ id: 'g1', name: 'x'.repeat(61), items: [], createdAt: 1 }],
    }),
    ' '.repeat(favorites.MAX_LIBRARY_BYTES + 1),
  ]) {
    assert.equal(favorites.parseLibraryStore(badPayload), null, `must reject payload: ${badPayload.slice(0, 60)}`)
    assert.equal(({}).polluted, undefined)
  }

  // Invalid mutations return persisted: false without throwing
  const storageFull = createMockStorage({ quotaAfterWrites: 0 })
  await withMockGlobals({ localStorage: storageFull }, () => {
    const resFav = favorites.toggleFavorite('3_1')
    assert.equal(resFav.persisted, false)
    assert.ok(resFav.error)
    assert.deepEqual(resFav.store.favorites, ['3_1'])

    const resGroup = favorites.createGroup('Valid Name', resFav.store)
    assert.equal(resGroup.persisted, false)
    assert.ok(resGroup.error)

    const badKey = favorites.toggleFavorite('__proto__', resFav.store)
    assert.equal(badKey.persisted, false)

    const emptyName = favorites.createGroup('   ', resFav.store)
    assert.equal(emptyName.persisted, false)
  })

  // Missing localStorage (SSR / disabled) and throwing getItem
  await withMockGlobals({ localStorage: undefined }, () => {
    const res = favorites.readLibraryStore()
    assert.equal(res.persisted, false)
    assert.deepEqual(res.store, { version: 1, favorites: [], groups: [] })
  })

  const brokenStorage = createMockStorage({ throwOnGet: true })
  await withMockGlobals({ localStorage: brokenStorage }, () => {
    const res = favorites.readLibraryStore()
    assert.equal(res.persisted, false)
    assert.ok(res.error)
  })
})

// ---------------------------------------------------------------------------
// 3. knotInfo.ts
// ---------------------------------------------------------------------------

test('parseKnotInfoHtml parses valid KnotInfo XHTML and rejects empty, mismatched, or error pages', () => {
  const html = makeSampleKnotInfoHtml('3_1')
  const parsed = knotInfo.parseKnotInfoHtml(html, '3_1', 123456)
  assert.ok(parsed)
  assert.equal(parsed.knotId, '3_1')
  assert.equal(parsed.name, '3_1')
  assert.equal(parsed.dtName, '3a_1')
  assert.equal(parsed.crossingNumber, '3')
  assert.equal(parsed.threeGenus, '1')
  assert.equal(parsed.signature, '−2')
  assert.equal(parsed.determinant, '3')
  assert.equal(parsed.alexanderPolynomial, 't^-1 - 1 + t')
  assert.equal(parsed.jonesPolynomial, 't + t^3 - t^4')
  assert.equal(parsed.source, 'live')
  assert.equal(parsed.fetchedAt, 123456)
  assert.equal(parsed.knotInfoUrl, 'https://knotinfo.org/results.php?searchmode=singleknot&submittype=singleknot&singleknot=3_1')
  assert.equal(parsed.diagramUrl, 'https://knotinfo.org/diagram_display.php?3_1')

  // Reject error / maintenance / <3 fields / mismatched name / invalid knotId
  assert.equal(knotInfo.parseKnotInfoHtml('<html><body>Nothing found</body></html>', '3_1'), null)
  assert.equal(
    knotInfo.parseKnotInfoHtml(
      '<tr class="result"><td>name:</td><td>3_1</td></tr><tr class="result"><td>crossing_number:</td><td>3</td></tr>',
      '3_1',
    ),
    null,
  )
  assert.equal(knotInfo.parseKnotInfoHtml(makeSampleKnotInfoHtml('4_1'), '3_1'), null)
  assert.equal(knotInfo.parseKnotInfoHtml(makeSampleKnotInfoHtml('3_1'), 'invalid_id'), null)

  // Forbidden keys in HTML table rows are ignored safely
  const htmlWithProto = makeSampleKnotInfoHtml('3_1', { __proto__: 'evil', constructor: 'evil' })
  const safeParsed = knotInfo.parseKnotInfoHtml(htmlWithProto, '3_1')
  assert.ok(safeParsed)
  assert.equal(Object.hasOwn(safeParsed.rawFields, '__proto__'), false)
  assert.equal(Object.hasOwn(safeParsed.rawFields, 'constructor'), false)
  assert.equal(({}).polluted, undefined)
})

test('getOfflineKnotInfo covers 0_1 and all 249 prime knots cleanly', () => {
  const unknot = knotInfo.getOfflineKnotInfo('0_1')
  assert.ok(unknot)
  assert.equal(unknot.knotId, '0_1')
  assert.equal(unknot.source, 'offline-fallback')
  assert.equal(unknot.crossingNumber, '0')
  assert.equal(unknot.threeGenus, '0')
  assert.equal(unknot.diagramUrl, 'https://knotinfo.org/results.php?searchmode=singleknot&submittype=singleknot&singleknot=0_1')

  for (const k of catalog.knots) {
    const rec = knotInfo.getOfflineKnotInfo(k.id)
    assert.ok(rec, `missing offline fallback for ${k.id}`)
    assert.equal(rec.knotId, k.id)
    assert.equal(rec.source, 'offline-fallback')
    assert.equal(rec.crossingNumber, k.id.split('_')[0])
    assert.equal(rec.threeGenus, String(k.genus))
    assert.equal(rec.dtName, k.alias)
    assert.ok(rec.braidIndex && Number(rec.braidIndex) >= 2)
    assert.ok(rec.braidLength && Number(rec.braidLength) >= 3)
  }

  assert.equal(knotInfo.getOfflineKnotInfo('99_999'), null)
  assert.equal(knotInfo.getOfflineKnotInfo('not-an-id'), null)
})

test('knotInfo local cache handles 7-day TTL, LRU eviction, QuotaExceededError recovery, and prototype pollution', async () => {
  const storage = createMockStorage()
  await withMockGlobals({ localStorage: storage }, () => {
    const t0 = 1_700_000_000_000
    const rec = knotInfo.parseKnotInfoHtml(makeSampleKnotInfoHtml('3_1'), '3_1', t0)
    assert.ok(rec)

    const saved = knotInfo.saveCachedKnotInfo(rec, t0)
    assert.equal(saved.persisted, true)

    const freshHit = knotInfo.getCachedKnotInfo('3_1', t0 + 1000)
    assert.ok(freshHit)
    assert.equal(freshHit.fresh, true)
    assert.equal(freshHit.record.source, 'cached')

    // Expired after 7 days
    const expiredHit = knotInfo.getCachedKnotInfo('3_1', t0 + knotInfo.KNOTINFO_TTL_MS + 1)
    assert.ok(expiredHit)
    assert.equal(expiredHit.fresh, false)

    // LRU cap > KNOTINFO_MAX_CACHE_ENTRIES (150)
    storage.clear()
    for (let i = 0; i < 155; i++) {
      const k = catalog.knots[i]
      const r = knotInfo.parseKnotInfoHtml(makeSampleKnotInfoHtml(k.id), k.id, t0 + i)
      knotInfo.saveCachedKnotInfo(r, t0 + i)
    }
    const rawCached = JSON.parse(storage.getItem(knotInfo.KNOTINFO_CACHE_KEY))
    assert.equal(rawCached.entries.length, knotInfo.KNOTINFO_MAX_CACHE_ENTRIES)
    // Oldest entries (first 5) evicted
    assert.equal(knotInfo.getCachedKnotInfo(catalog.knots[0].id, t0 + 200), null)
    assert.ok(knotInfo.getCachedKnotInfo(catalog.knots[154].id, t0 + 200))

    // Prototype-polluting payload in cache is ignored cleanly
    storage.setItem(
      knotInfo.KNOTINFO_CACHE_KEY,
      '{"version":1,"entries":[],"__proto__":{"polluted":true}}',
    )
    assert.equal(knotInfo.getCachedKnotInfo('3_1', t0), null)
    assert.equal(({}).polluted, undefined)
  })

  // QuotaExceededError half-eviction retry succeeds on 2nd setItem
  const flakeyStorage = createMockStorage({ quotaAfterWrites: 2 })
  await withMockGlobals({ localStorage: flakeyStorage }, () => {
    const t0 = 1_700_000_000_000
    const r1 = knotInfo.parseKnotInfoHtml(makeSampleKnotInfoHtml('3_1'), '3_1', t0)
    const r2 = knotInfo.parseKnotInfoHtml(makeSampleKnotInfoHtml('4_1'), '4_1', t0 + 1)
    assert.equal(knotInfo.saveCachedKnotInfo(r1, t0).persisted, true)
    assert.equal(knotInfo.saveCachedKnotInfo(r2, t0 + 1).persisted, true)
  })

  // Always-throwing storage returns persisted: false without throwing
  const deadStorage = createMockStorage({ quotaAfterWrites: 0 })
  await withMockGlobals({ localStorage: deadStorage }, () => {
    const r1 = knotInfo.parseKnotInfoHtml(makeSampleKnotInfoHtml('3_1'), '3_1', 1000)
    const res = knotInfo.saveCachedKnotInfo(r1, 1000)
    assert.equal(res.persisted, false)
    assert.ok(res.error)
  })
})

test('syncKnotInfo supports live transport, preserves cache on failure, drops stale responses, and avoids fetch in Web mode', async () => {
  const storage = createMockStorage()
  let fetchCalls = 0
  const spyFetch = async () => {
    fetchCalls += 1
    throw new Error('fetch should not be called')
  }

  await withMockGlobals({ localStorage: storage, fetch: spyFetch }, async () => {
    const t0 = 1_700_000_000_000

    // 1. Web offline fallback without transport makes 0 fetch() calls
    const webRes = await knotInfo.syncKnotInfo('3_1', { now: t0 })
    assert.equal(fetchCalls, 0)
    assert.equal(webRes.fromNetwork, false)
    assert.equal(webRes.record?.source, 'offline-fallback')

    // 2. Injectable live transport populates cache
    const liveHtml = makeSampleKnotInfoHtml('3_1', { hyperbolic_volume: '0 (torus)', signature: '&minus;2' })
    const liveRes = await knotInfo.syncKnotInfo('3_1', {
      now: t0,
      transport: async (requestId, knotId) => ({
        requestId,
        knotId,
        ok: true,
        html: liveHtml,
        status: 200,
      }),
    })
    assert.equal(liveRes.fromNetwork, true)
    assert.equal(liveRes.persisted, true)
    assert.equal(liveRes.record?.source, 'live')
    assert.equal(liveRes.record?.hyperbolicVolume, '0 (torus)')

    // 3. Subsequent non-forced sync uses fresh cache without hitting transport
    let transportCalls = 0
    const cachedRes = await knotInfo.syncKnotInfo('3_1', {
      now: t0 + 1000,
      transport: async () => {
        transportCalls += 1
        return { requestId: '', knotId: '3_1', ok: false }
      },
    })
    assert.equal(transportCalls, 0)
    assert.equal(cachedRes.fromNetwork, false)
    assert.equal(cachedRes.record?.source, 'cached')
    assert.equal(cachedRes.record?.hyperbolicVolume, '0 (torus)')

    // 4. Forced sync returning empty/error HTML preserves valid cache
    const failedSync = await knotInfo.syncKnotInfo('3_1', {
      force: true,
      now: t0 + 2000,
      transport: async (requestId, knotId) => ({
        requestId,
        knotId,
        ok: true,
        html: '<html><body>Maintenance in progress</body></html>',
      }),
    })
    assert.equal(failedSync.fromNetwork, false)
    assert.ok(failedSync.error)
    assert.equal(failedSync.record?.source, 'cached')
    assert.equal(failedSync.record?.hyperbolicVolume, '0 (torus)')

    // 5. createKnotInfoController drops stale in-flight response when active knot changes
    const controller = knotInfo.createKnotInfoController()
    const resolved = []
    let releaseFirst
    const firstDone = controller.sync(
      '4_1',
      res => resolved.push(res.record?.knotId ?? null),
      {
        force: true,
        now: t0 + 3000,
        transport: (requestId, knotId) =>
          new Promise(resolve => {
            releaseFirst = () =>
              resolve({ requestId, knotId, ok: true, html: makeSampleKnotInfoHtml('4_1') })
          }),
      },
    )
    // Switch active knot while 4_1 request is still in-flight
    controller.setActiveKnot('5_1')
    releaseFirst()
    await firstDone
    assert.deepEqual(resolved, [], 'stale response for 4_1 must not invoke callback')

    assert.equal(fetchCalls, 0, 'Web mode must never call global fetch()')
  })
})

// ---------------------------------------------------------------------------
// 4. KnotSidebar SSR rendering
// ---------------------------------------------------------------------------

test('KnotSidebar renders cleanly via renderToStaticMarkup across en/zh, open/closed, 0_1, prime knot, and link', () => {
  const cases = [
    {
      name: 'open prime knot en',
      props: {
        open: true,
        activeKey: '3_1',
        activeKnotInfoId: '3_1',
        activeWord: 'AAA',
        activeLabel: 'Trefoil',
        lang: 'en',
        onSelectKnot: () => {},
      },
      expectInclude: [
        'data-open="true"',
        '259/259',
        '<span class="knot-action-label">Sync</span>',
        '<span class="knot-action-label">Open</span>',
        'data-tooltip="Sync KnotInfo"',
        'data-tooltip="Open on KnotInfo"',
        'class="katex"',
        'Offline',
      ],
      expectExclude: ['aria-hidden="true" data-open', 'data-math-fallback="true"', '>Sync KnotInfo<', '>Open on KnotInfo<'],
    },
    {
      name: 'closed prime knot zh',
      props: {
        open: false,
        activeKey: '9_35',
        activeKnotInfoId: '9_35',
        activeWord: 'ABaBcbCAb',
        activeLabel: '9₃₅',
        lang: 'zh',
        onSelectKnot: () => {},
      },
      expectInclude: [
        'data-open="false"',
        'aria-hidden="true"',
        '纽结库',
        '<span class="knot-action-label">同步</span>',
        '<span class="knot-action-label">打开</span>',
        'data-tooltip="同步 KnotInfo"',
        'data-tooltip="在 KnotInfo 打开"',
      ],
      expectExclude: ['data-math-fallback="true"', '>同步 KnotInfo<', '>在 KnotInfo 打开<'],
    },
    {
      name: 'open unknot 0_1 en',
      props: {
        open: true,
        activeKey: 'preset:Unknot',
        activeKnotInfoId: '0_1',
        activeWord: '',
        activeLabel: 'Unknot',
        lang: 'en',
        onSelectKnot: () => {},
      },
      expectInclude: ['0_1', 'Unknot', 'Offline'],
      expectExclude: ['Local / Link entry'],
    },
    {
      name: 'open link / custom braid en',
      props: {
        open: true,
        activeKey: 'preset:Two rings',
        activeKnotInfoId: null,
        activeWord: '2:',
        activeLabel: 'Two rings',
        lang: 'en',
        onSelectKnot: () => {},
      },
      expectInclude: ['Local / Link entry', 'Components'],
      expectExclude: [],
    },
  ]

  for (const c of cases) {
    const html = renderToStaticMarkup(React.createElement(KnotSidebar, c.props))
    assert.ok(html.includes('class="knot-sidebar"'), `${c.name}: renders aside`)
    for (const needle of c.expectInclude) {
      assert.ok(html.includes(needle), `${c.name}: expected markup to include "${needle}"`)
    }
    for (const needle of c.expectExclude) {
      assert.ok(!html.includes(needle), `${c.name}: expected markup to exclude "${needle}"`)
    }
  }
})
