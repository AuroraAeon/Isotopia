import catalog from '../catalog.json'
import { parse } from '../math/braid.ts'
import { knotId, type Entry } from './data.ts'
import type { LibraryStore } from './favorites.ts'

export type CollectionFilter =
  | 'all'
  | 'presets'
  | 'prime'
  | 'favorites'
  | { groupId: string }

export type CrossingsFilter =
  | 'all'
  | '0-2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '10'

export type GenusFilter = 'all' | '0' | '1' | '2' | '3' | '4'

export type TopologyFilter =
  | 'all'
  | 'knot'
  | 'link'
  | 'alternating'
  | 'non-alternating'

export type BraidClassFilter = 'all' | 'positive' | 'homogeneous'

export type StrandsFilter = 'all' | '1-2' | '3' | '4' | '5+'

export type KnotFilterState = {
  query: string
  collection: CollectionFilter
  crossings: CrossingsFilter
  genus: GenusFilter
  topology: TopologyFilter
  braidClass: BraidClassFilter
  strands: StrandsFilter
}

export const DEFAULT_KNOT_FILTER: KnotFilterState = {
  query: '',
  collection: 'all',
  crossings: 'all',
  genus: 'all',
  topology: 'all',
  braidClass: 'all',
  strands: 'all',
}

export type KnotCatalogItem = {
  key: string
  knotInfoId: string | null
  id: string | null
  alias: string | null
  presetLabel: string | null
  isPreset: boolean
  isPrime: boolean
  presetOrder: number | null
  word: string
  dt: number[] | null
  labelEn: string
  labelZh: string
  displayId: string
  crossingNumber: number
  genus: number
  surfaceGenus: number
  strands: number
  bandCount: number
  twists: number
  components: number
  isKnot: boolean
  alternating: boolean | null
  positive: boolean
  homogeneous: boolean
  searchFieldsLower: string[]
}

const PRESET_NAMES: Record<string, { en: string; zh: string }> = {
  Unknot: { en: 'Unknot', zh: '平凡结' },
  Trefoil: { en: 'Trefoil', zh: '三叶结' },
  'Figure 8': { en: 'Figure eight', zh: '八字结' },
  '5-foil': { en: '5-foil', zh: '五叶结' },
  '7-foil': { en: '7-foil', zh: '七叶结' },
  'Two rings': { en: 'Two rings', zh: '分离双环' },
  'Hopf ring': { en: 'Hopf link', zh: '霍普夫链环' },
  Whitehead: { en: 'Whitehead', zh: '怀特黑德链环' },
  '4-foil': { en: '4-foil', zh: '四叶链环' },
  '6-foil': { en: '6-foil', zh: '六叶链环' },
  Borromean: { en: 'Borromean rings', zh: '博罗米安环' },
  'P 2,2,2': { en: 'Pretzel 2,2,2', zh: 'Pretzel 2,2,2' },
  'P 1,3,5': { en: 'Pretzel 1,3,5', zh: 'Pretzel 1,3,5' },
  'P 1,-3,5': { en: 'Pretzel 1,-3,5', zh: 'Pretzel 1,-3,5' },
}

function buildCatalog(): KnotCatalogItem[] {
  const presetByWord = new Map<string, { label: string; word: string; index: number }>()
  catalog.presets.forEach((p, index) => {
    presetByWord.set(p.word, { label: p.label, word: p.word, index })
  })

  const primeByWord = new Map<string, Entry>()
  for (const k of catalog.knots) {
    primeByWord.set(k.word, k)
  }

  const makeItem = (
    entry: Entry | null,
    preset: { label: string; word: string; index: number } | null,
  ): KnotCatalogItem => {
    const word = entry ? entry.word : preset!.word
    const parsed = parse(word)
    const key = entry ? entry.id : `preset:${preset!.label}`
    const knotInfoId = entry ? entry.id : word === '' ? '0_1' : null
    const isPrime = Boolean(entry)
    const isPreset = Boolean(preset)

    const crossingNumber = entry
      ? Number(entry.id.split('_')[0])
      : parsed.twists

    const genus = entry ? entry.genus : parsed.genus
    const positive =
      parsed.generators !== null &&
      parsed.generators.length > 0 &&
      parsed.generators.every(g => g > 0)

    let labelEn: string
    let labelZh: string
    if (preset && PRESET_NAMES[preset.label]) {
      labelEn = PRESET_NAMES[preset.label].en
      labelZh = PRESET_NAMES[preset.label].zh
    } else if (entry) {
      const sub = knotId(entry.id)
      labelEn = `Knot ${sub}`
      labelZh = `纽结 ${sub}`
    } else {
      const sub = knotId(preset!.label)
      labelEn = sub
      labelZh = sub
    }

    const displayId = entry
      ? knotId(entry.id)
      : word === ''
        ? '0₁'
        : preset!.label

    const searchFieldsLower: string[] = []
    if (entry) {
      searchFieldsLower.push(
        entry.id.toLowerCase(),
        knotId(entry.id).toLowerCase(),
        entry.alias.toLowerCase(),
        entry.dt.join(','),
        entry.dt.join(' '),
      )
    }
    if (preset) {
      searchFieldsLower.push(preset.label.toLowerCase())
    }
    if (knotInfoId) {
      searchFieldsLower.push(knotInfoId.toLowerCase())
    }
    searchFieldsLower.push(labelEn.toLowerCase(), labelZh.toLowerCase())

    return {
      key,
      knotInfoId,
      id: entry?.id ?? null,
      alias: entry?.alias ?? null,
      presetLabel: preset?.label ?? null,
      isPreset,
      isPrime,
      presetOrder: preset ? preset.index : null,
      word,
      dt: entry ? [...entry.dt] : null,
      labelEn,
      labelZh,
      displayId,
      crossingNumber,
      genus,
      surfaceGenus: parsed.genus,
      strands: parsed.n,
      bandCount: parsed.bands.length,
      twists: parsed.twists,
      components: parsed.count,
      isKnot: parsed.count === 1,
      alternating: entry ? entry.alias.includes('a_') : null,
      positive,
      homogeneous: parsed.homogeneous,
      searchFieldsLower,
    }
  }

  const items: KnotCatalogItem[] = []

  // Place Unknot first when present in presets, then prime knots in Rolfsen order,
  // then remaining non-prime presets (links / pretzels).
  const unknotPreset = presetByWord.get('') ?? null
  if (unknotPreset && !primeByWord.has('')) {
    items.push(makeItem(null, unknotPreset))
  }

  for (const k of catalog.knots) {
    const preset = presetByWord.get(k.word) ?? null
    items.push(makeItem(k, preset))
  }

  for (const p of catalog.presets) {
    if (p.word === '' || primeByWord.has(p.word)) continue
    const preset = presetByWord.get(p.word) ?? null
    if (preset) items.push(makeItem(null, preset))
  }

  return items
}

export const CATALOG_ITEMS: readonly KnotCatalogItem[] = buildCatalog()

const ITEM_BY_KEY = new Map<string, KnotCatalogItem>(CATALOG_ITEMS.map(item => [item.key, item]))
const ITEM_BY_WORD = new Map<string, KnotCatalogItem>(CATALOG_ITEMS.map(item => [item.word, item]))
const ITEM_BY_KNOTINFO_ID = new Map<string, KnotCatalogItem>(
  CATALOG_ITEMS.filter(item => item.knotInfoId !== null).map(item => [item.knotInfoId!, item]),
)

export function findCatalogItemByKey(key: string): KnotCatalogItem | undefined {
  return ITEM_BY_KEY.get(key)
}

export function findCatalogItemByWord(word: string): KnotCatalogItem | undefined {
  return ITEM_BY_WORD.get(word)
}

export function findCatalogItemByKnotInfoId(knotIdValue: string): KnotCatalogItem | undefined {
  return ITEM_BY_KNOTINFO_ID.get(knotIdValue)
}

function matchesQuery(item: KnotCatalogItem, rawQuery: string): boolean {
  const trimmed = rawQuery.trim()
  if (!trimmed) return true
  const compact = trimmed.replaceAll(' ', '')
  const lower = trimmed.toLowerCase()
  const compactLower = compact.toLowerCase()

  if (compact && item.word.includes(compact)) return true
  for (const field of item.searchFieldsLower) {
    if (field.includes(lower) || (compactLower && field.includes(compactLower))) {
      return true
    }
  }
  return false
}

function matchesCrossings(item: KnotCatalogItem, filter: CrossingsFilter): boolean {
  if (filter === 'all') return true
  if (filter === '0-2') return item.crossingNumber >= 0 && item.crossingNumber <= 2
  return item.crossingNumber === Number(filter)
}

function matchesGenus(item: KnotCatalogItem, filter: GenusFilter): boolean {
  if (filter === 'all') return true
  return item.genus === Number(filter)
}

function matchesTopology(item: KnotCatalogItem, filter: TopologyFilter): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'knot':
      return item.isKnot
    case 'link':
      return !item.isKnot
    case 'alternating':
      return item.alternating === true
    case 'non-alternating':
      return item.alternating === false
  }
}

function matchesBraidClass(item: KnotCatalogItem, filter: BraidClassFilter): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'positive':
      return item.positive
    case 'homogeneous':
      return item.homogeneous
  }
}

function matchesStrands(item: KnotCatalogItem, filter: StrandsFilter): boolean {
  switch (filter) {
    case 'all':
      return true
    case '1-2':
      return item.strands <= 2
    case '3':
      return item.strands === 3
    case '4':
      return item.strands === 4
    case '5+':
      return item.strands >= 5
  }
}

export function filterKnotCatalog(
  items: readonly KnotCatalogItem[],
  filter: KnotFilterState,
  library?: LibraryStore,
): KnotCatalogItem[] {
  const favSet = filter.collection === 'favorites'
    ? new Set(library?.favorites ?? [])
    : null
  const groupId = typeof filter.collection === 'object' ? filter.collection.groupId : null
  const groupSet = groupId !== null
    ? new Set(library?.groups.find(g => g.id === groupId)?.items ?? [])
    : null

  const filtered = items.filter(item => {
    if (filter.collection === 'presets' && !item.isPreset) return false
    if (filter.collection === 'prime' && !item.isPrime) return false
    if (favSet && !favSet.has(item.key)) return false
    if (groupSet && !groupSet.has(item.key)) return false
    if (!matchesCrossings(item, filter.crossings)) return false
    if (!matchesGenus(item, filter.genus)) return false
    if (!matchesTopology(item, filter.topology)) return false
    if (!matchesBraidClass(item, filter.braidClass)) return false
    if (!matchesStrands(item, filter.strands)) return false
    if (!matchesQuery(item, filter.query)) return false
    return true
  })

  if (filter.collection === 'presets') {
    filtered.sort((a, b) => (a.presetOrder ?? 9999) - (b.presetOrder ?? 9999))
  }

  return filtered
}

export function countActiveFacets(filter: KnotFilterState): number {
  let count = 0
  if (filter.query.trim()) count++
  if (filter.collection !== 'all') count++
  if (filter.crossings !== 'all') count++
  if (filter.genus !== 'all') count++
  if (filter.topology !== 'all') count++
  if (filter.braidClass !== 'all') count++
  if (filter.strands !== 'all') count++
  return count
}
