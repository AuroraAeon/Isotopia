import catalog from '../catalog.json'
import { parse } from '../math/braid.ts'
import { invariants } from '../math/invariants.ts'
import {
  buildKnotInfoUrl,
  desktopBridge,
  isValidKnotId,
  type KnotInfoFetchResult,
} from '../platform/desktopBridge.ts'
import type { Entry } from './data.ts'

export const KNOTINFO_CACHE_KEY = 'isotopia.knotinfo.cache.v1'
export const KNOTINFO_MAX_CACHE_ENTRIES = 150
export const KNOTINFO_MAX_CACHE_BYTES = 184_320 // ~180 KiB
export const KNOTINFO_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export type KnotInfoSource = 'live' | 'cached' | 'offline-fallback'

export type KnotInfoRecord = {
  knotId: string
  name: string
  dtName?: string
  dtNotation?: string
  alternating?: string
  fibered?: string
  crossingNumber?: string
  threeGenus?: string
  smoothFourGenus?: string
  unknottingNumber?: string
  bridgeIndex?: string
  braidIndex?: string
  braidLength?: string
  braidNotation?: string
  signature?: string
  determinant?: string
  alexanderPolynomial?: string
  jonesPolynomial?: string
  conwayPolynomial?: string
  homflyPolynomial?: string
  hyperbolicVolume?: string
  symmetryType?: string
  geometricType?: string
  surfaceGenus?: string
  knotInfoUrl: string
  diagramUrl: string
  rawFields: Record<string, string>
  fetchedAt: number
  source: KnotInfoSource
}

export type KnotInfoTransport = (
  requestId: string,
  knotId: string,
) => Promise<KnotInfoFetchResult>

type CacheEntry = {
  record: KnotInfoRecord
  lastAccessed: number
}

type CacheStore = {
  version: 1
  entries: CacheEntry[]
}

type OfflineSupplement = {
  signature?: string
  unknottingNumber?: string
  bridgeIndex?: string
  fibered?: string
  smoothFourGenus?: string
  symmetryType?: string
  geometricType?: string
}

const OFFLINE_SUPPLEMENT: Record<string, OfflineSupplement> = {
  '0_1': { signature: '0', unknottingNumber: '0', bridgeIndex: '1', fibered: 'Y', smoothFourGenus: '0', symmetryType: 'Reversible, Amphicheiral', geometricType: 'Trivial' },
  '3_1': { signature: '−2', unknottingNumber: '1', bridgeIndex: '2', fibered: 'Y', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Torus (2, 3)' },
  '4_1': { signature: '0', unknottingNumber: '1', bridgeIndex: '2', fibered: 'Y', smoothFourGenus: '1', symmetryType: 'Reversible, Amphicheiral', geometricType: 'Hyperbolic' },
  '5_1': { signature: '−4', unknottingNumber: '2', bridgeIndex: '2', fibered: 'Y', smoothFourGenus: '2', symmetryType: 'Reversible, Chiral', geometricType: 'Torus (2, 5)' },
  '5_2': { signature: '−2', unknottingNumber: '1', bridgeIndex: '2', fibered: 'N', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '6_1': { signature: '0', unknottingNumber: '1', bridgeIndex: '2', fibered: 'N', smoothFourGenus: '0', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '6_2': { signature: '−2', unknottingNumber: '1', bridgeIndex: '2', fibered: 'Y', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '6_3': { signature: '0', unknottingNumber: '1', bridgeIndex: '2', fibered: 'Y', smoothFourGenus: '0', symmetryType: 'Reversible, Amphicheiral', geometricType: 'Hyperbolic' },
  '7_1': { signature: '−6', unknottingNumber: '3', bridgeIndex: '2', fibered: 'Y', smoothFourGenus: '3', symmetryType: 'Reversible, Chiral', geometricType: 'Torus (2, 7)' },
  '7_2': { signature: '−2', unknottingNumber: '1', bridgeIndex: '2', fibered: 'N', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '7_3': { signature: '−4', unknottingNumber: '2', bridgeIndex: '2', fibered: 'N', smoothFourGenus: '2', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '7_4': { signature: '−2', unknottingNumber: '2', bridgeIndex: '2', fibered: 'N', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '7_5': { signature: '−4', unknottingNumber: '2', bridgeIndex: '2', fibered: 'N', smoothFourGenus: '2', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '7_6': { signature: '−2', unknottingNumber: '1', bridgeIndex: '2', fibered: 'Y', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '7_7': { signature: '0', unknottingNumber: '1', bridgeIndex: '2', fibered: 'Y', smoothFourGenus: '0', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '8_19': { signature: '−6', unknottingNumber: '3', bridgeIndex: '3', fibered: 'Y', smoothFourGenus: '3', symmetryType: 'Reversible, Chiral', geometricType: 'Torus (3, 4)' },
  '8_20': { signature: '0', unknottingNumber: '1', bridgeIndex: '3', fibered: 'Y', smoothFourGenus: '0', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '8_21': { signature: '−2', unknottingNumber: '1', bridgeIndex: '3', fibered: 'Y', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '9_35': { signature: '−2', unknottingNumber: '3', bridgeIndex: '3', fibered: 'N', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '9_42': { signature: '2', unknottingNumber: '1', bridgeIndex: '3', fibered: 'N', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '9_43': { signature: '−4', unknottingNumber: '2', bridgeIndex: '3', fibered: 'Y', smoothFourGenus: '2', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '9_44': { signature: '0', unknottingNumber: '1', bridgeIndex: '3', fibered: 'Y', smoothFourGenus: '0', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '9_45': { signature: '−2', unknottingNumber: '1', bridgeIndex: '3', fibered: 'Y', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '9_46': { signature: '0', unknottingNumber: '2', bridgeIndex: '3', fibered: 'N', smoothFourGenus: '0', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '9_47': { signature: '−2', unknottingNumber: '2', bridgeIndex: '3', fibered: 'Y', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '9_48': { signature: '2', unknottingNumber: '2', bridgeIndex: '3', fibered: 'N', smoothFourGenus: '1', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
  '9_49': { signature: '−4', unknottingNumber: '3', bridgeIndex: '3', fibered: 'N', smoothFourGenus: '2', symmetryType: 'Reversible, Chiral', geometricType: 'Hyperbolic' },
}

const CATALOG_BY_ID = new Map<string, Entry>(catalog.knots.map(k => [k.id, k]))

function safeFromCodePoint(code: number): string {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
    return ''
  }
  return String.fromCodePoint(code)
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&sup1;/g, '¹')
    .replace(/&sup2;/g, '²')
    .replace(/&sup3;/g, '³')
    .replace(/&minus;|&#8722;|&#x2212;/gi, '−')
    .replace(/&#(\d+);/g, (_, d: string) => safeFromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => safeFromCodePoint(parseInt(h, 16)))
}

function cleanCellHtml(cellHtml: string): string {
  const withPowers = cellHtml
    .replace(/<sup\b[^>]*>([\s\S]*?)<\/sup>/gi, (_, inner: string) => {
      const clean = inner.replace(/<[^>]+>/g, '').trim()
      return clean ? `^${clean}` : ''
    })
    .replace(/<sub\b[^>]*>([\s\S]*?)<\/sub>/gi, (_, inner: string) => {
      const clean = inner.replace(/<[^>]+>/g, '').trim()
      return clean ? `_${clean}` : ''
    })
    .replace(/<\/?(?:td|th|tr|table|thead|tbody|tfoot|div|p|li|ul|ol|br|hr|section|article)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')

  return decodeHtmlEntities(withPowers).replace(/\s+/g, ' ').trim()
}

function extractResultRows(html: string): string[] {
  const rows: string[] = []
  const stack: Array<{ bodyStart: number; isResult: boolean }> = []
  const tagRe = /<!--[\s\S]*?-->|<(\/?)tr\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi
  const resultClassRe = /\bclass\s*=\s*(?:"[^"]*\bresult\b[^"]*"|'[^']*\bresult\b[^']*')/i

  for (const match of html.matchAll(tagRe)) {
    const full = match[0]
    if (full.startsWith('<!--')) continue
    const isClose = match[1] === '/'
    const attrs = match[2] ?? ''
    const idx = match.index ?? 0

    if (!isClose) {
      stack.push({
        bodyStart: idx + full.length,
        isResult: resultClassRe.test(attrs),
      })
    } else if (stack.length > 0) {
      const frame = stack.pop()!
      if (frame.isResult) {
        rows.push(html.slice(frame.bodyStart, idx))
      }
    }
  }
  return rows
}

function extractDirectCells(rowBody: string): string[] {
  const cells: string[] = []
  let depth = 0
  let cellStart = -1
  const tagRe = /<!--[\s\S]*?-->|<(\/?)td\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi

  for (const match of rowBody.matchAll(tagRe)) {
    const full = match[0]
    if (full.startsWith('<!--')) continue
    const isClose = match[1] === '/'
    const idx = match.index ?? 0

    if (!isClose) {
      if (depth === 0) {
        cellStart = idx + full.length
      }
      depth++
    } else if (depth > 0) {
      depth--
      if (depth === 0 && cellStart >= 0) {
        cells.push(rowBody.slice(cellStart, idx))
        cellStart = -1
      }
    }
  }
  return cells
}

function normalizeFieldKey(rawLabel: string): string {
  return rawLabel
    .replace(/:\s*$/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
}

export function parseKnotInfoHtml(
  html: string,
  expectedKnotId: string,
  now = Date.now(),
): KnotInfoRecord | null {
  if (typeof html !== 'string' || !isValidKnotId(expectedKnotId)) return null
  const trimmedHtml = html.trim()
  if (!trimmedHtml || trimmedHtml.length > 512_000) return null

  const rawFields: Record<string, string> = Object.create(null) as Record<string, string>
  let parsedCount = 0

  for (const rowBody of extractResultRows(trimmedHtml)) {
    const cells = extractDirectCells(rowBody)
    if (cells.length < 2) continue

    const key = normalizeFieldKey(cleanCellHtml(cells[0]))
    if (!key || FORBIDDEN_KEYS.has(key)) continue

    const value = cleanCellHtml(cells[1])
    if (!Object.hasOwn(rawFields, key)) {
      parsedCount++
    }
    rawFields[key] = value
  }

  if (parsedCount < 3) return null

  const name = rawFields.name?.trim()
  if (!name || name.toLowerCase() !== expectedKnotId.toLowerCase()) {
    return null
  }

  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      if (Object.hasOwn(rawFields, k) && rawFields[k] !== '') {
        return rawFields[k]
      }
    }
    return undefined
  }

  const safeRaw: Record<string, string> = {}
  for (const [k, v] of Object.entries(rawFields)) {
    if (!FORBIDDEN_KEYS.has(k)) {
      safeRaw[k] = v
    }
  }

  return {
    knotId: expectedKnotId,
    name,
    dtName: pick('dt_name'),
    dtNotation: pick('dt_notation'),
    alternating: pick('alternating'),
    fibered: pick('fibered'),
    crossingNumber: pick('crossing_number'),
    threeGenus: pick('three_genus', '3_genus'),
    smoothFourGenus: pick('smooth_four_genus', '4_genus', 'four_genus'),
    unknottingNumber: pick('unknotting_number'),
    bridgeIndex: pick('bridge_index'),
    braidIndex: pick('braid_index'),
    braidLength: pick('braid_length'),
    braidNotation: pick('braid_notation'),
    signature: pick('signature'),
    determinant: pick('determinant'),
    alexanderPolynomial: pick('alexander_polynomial'),
    jonesPolynomial: pick('jones_polynomial'),
    conwayPolynomial: pick('conway_polynomial'),
    homflyPolynomial: pick('homfly_polynomial'),
    hyperbolicVolume: pick('hyperbolic_volume'),
    symmetryType: pick('symmetry_type'),
    geometricType: pick('geometric_type'),
    knotInfoUrl: buildKnotInfoUrl('results', expectedKnotId),
    diagramUrl: buildKnotInfoUrl('diagram', expectedKnotId),
    rawFields: safeRaw,
    fetchedAt: now,
    source: 'live',
  }
}

export function getOfflineKnotInfo(knotId: string): KnotInfoRecord | null {
  if (!isValidKnotId(knotId)) return null

  const entry = knotId === '0_1' ? undefined : CATALOG_BY_ID.get(knotId)
  if (knotId !== '0_1' && !entry) return null

  const word = entry ? entry.word : ''
  const parsed = parse(word)
  const crossingNumber = entry ? entry.id.split('_')[0] : '0'
  const threeGenus = entry ? String(entry.genus) : '0'
  const alternating = entry ? (entry.alias.includes('a_') ? 'Y' : 'N') : 'Y'
  const braidNotation = parsed.generators
    ? `{${parsed.generators.join(', ')}}`
    : word || '{}'

  const supp = OFFLINE_SUPPLEMENT[knotId]
  let fibered = supp?.fibered
  if (!fibered && parsed.homogeneous && parsed.parts === 1 && parsed.bands.length > 0) {
    fibered = 'Y'
  }

  let determinant: string | undefined
  let alexanderPolynomial: string | undefined
  let jonesPolynomial: string | undefined
  if (parsed.generators && parsed.bands.length <= 24 && parsed.n <= 8) {
    const inv = invariants(parsed.generators, parsed.n)
    determinant = inv.determinant ?? undefined
    alexanderPolynomial = inv.alexander ?? undefined
    jonesPolynomial = inv.jones ?? undefined
  }

  const rawFields: Record<string, string> = {
    name: knotId,
    crossing_number: crossingNumber,
    alternating,
    three_genus: threeGenus,
    braid_index: String(parsed.n),
    braid_length: String(parsed.bands.length),
    braid_notation: braidNotation,
  }
  if (entry) {
    rawFields.dt_name = entry.alias
    rawFields.dt_notation = entry.dt.join(' ')
  }
  if (fibered) rawFields.fibered = fibered
  if (determinant) rawFields.determinant = determinant
  if (alexanderPolynomial) rawFields.alexander_polynomial = alexanderPolynomial
  if (jonesPolynomial) rawFields.jones_polynomial = jonesPolynomial
  if (supp?.signature) rawFields.signature = supp.signature
  if (supp?.unknottingNumber) rawFields.unknotting_number = supp.unknottingNumber
  if (supp?.bridgeIndex) rawFields.bridge_index = supp.bridgeIndex
  if (supp?.smoothFourGenus) rawFields.smooth_four_genus = supp.smoothFourGenus
  if (supp?.symmetryType) rawFields.symmetry_type = supp.symmetryType
  if (supp?.geometricType) rawFields.geometric_type = supp.geometricType

  return {
    knotId,
    name: knotId,
    dtName: entry?.alias,
    dtNotation: entry ? entry.dt.join(' ') : undefined,
    alternating,
    fibered,
    crossingNumber,
    threeGenus,
    smoothFourGenus: supp?.smoothFourGenus,
    unknottingNumber: supp?.unknottingNumber,
    bridgeIndex: supp?.bridgeIndex,
    braidIndex: String(parsed.n),
    braidLength: String(parsed.bands.length),
    braidNotation,
    signature: supp?.signature,
    determinant,
    alexanderPolynomial,
    jonesPolynomial,
    symmetryType: supp?.symmetryType,
    geometricType: supp?.geometricType,
    surfaceGenus: String(parsed.genus),
    knotInfoUrl: buildKnotInfoUrl('results', knotId),
    diagramUrl: buildKnotInfoUrl('diagram', knotId),
    rawFields,
    fetchedAt: 0,
    source: 'offline-fallback',
  }
}

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

function hasForbiddenOwnKey(obj: object): boolean {
  for (const key of FORBIDDEN_KEYS) {
    if (Object.hasOwn(obj, key)) return true
  }
  return false
}

function sanitizeRecord(obj: unknown): KnotInfoRecord | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || hasForbiddenOwnKey(obj)) {
    return null
  }
  const r = obj as Record<string, unknown>
  if (
    !Object.hasOwn(r, 'knotId') ||
    !Object.hasOwn(r, 'name') ||
    !Object.hasOwn(r, 'fetchedAt') ||
    !isValidKnotId(r.knotId) ||
    typeof r.name !== 'string' ||
    typeof r.fetchedAt !== 'number' ||
    !Number.isFinite(r.fetchedAt)
  ) {
    return null
  }
  const knotId = r.knotId
  const rawFields: Record<string, string> = {}
  if (r.rawFields && typeof r.rawFields === 'object' && !Array.isArray(r.rawFields) && !hasForbiddenOwnKey(r.rawFields)) {
    for (const [k, v] of Object.entries(r.rawFields as Record<string, unknown>)) {
      if (!FORBIDDEN_KEYS.has(k) && typeof v === 'string') {
        rawFields[k] = v
      }
    }
  }

  const str = (k: string): string | undefined =>
    Object.hasOwn(r, k) && typeof r[k] === 'string' ? (r[k] as string) : undefined

  return {
    knotId,
    name: r.name,
    dtName: str('dtName'),
    dtNotation: str('dtNotation'),
    alternating: str('alternating'),
    fibered: str('fibered'),
    crossingNumber: str('crossingNumber'),
    threeGenus: str('threeGenus'),
    smoothFourGenus: str('smoothFourGenus'),
    unknottingNumber: str('unknottingNumber'),
    bridgeIndex: str('bridgeIndex'),
    braidIndex: str('braidIndex'),
    braidLength: str('braidLength'),
    braidNotation: str('braidNotation'),
    signature: str('signature'),
    determinant: str('determinant'),
    alexanderPolynomial: str('alexanderPolynomial'),
    jonesPolynomial: str('jonesPolynomial'),
    conwayPolynomial: str('conwayPolynomial'),
    homflyPolynomial: str('homflyPolynomial'),
    hyperbolicVolume: str('hyperbolicVolume'),
    symmetryType: str('symmetryType'),
    geometricType: str('geometricType'),
    surfaceGenus: str('surfaceGenus'),
    knotInfoUrl: buildKnotInfoUrl('results', knotId),
    diagramUrl: buildKnotInfoUrl('diagram', knotId),
    rawFields,
    fetchedAt: r.fetchedAt,
    source: 'cached',
  }
}

function readCacheStore(): CacheStore {
  const storage = getStorage()
  if (!storage) return { version: 1, entries: [] }
  try {
    const raw = storage.getItem(KNOTINFO_CACHE_KEY)
    if (!raw || raw.length > KNOTINFO_MAX_CACHE_BYTES * 2) return { version: 1, entries: [] }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || hasForbiddenOwnKey(parsed)) {
      return { version: 1, entries: [] }
    }
    const obj = parsed as Record<string, unknown>
    if (obj.version !== 1 || !Array.isArray(obj.entries)) {
      return { version: 1, entries: [] }
    }
    const entries: CacheEntry[] = []
    const seen = new Set<string>()
    for (const item of obj.entries) {
      if (!item || typeof item !== 'object' || Array.isArray(item) || hasForbiddenOwnKey(item)) continue
      const entry = item as Record<string, unknown>
      if (typeof entry.lastAccessed !== 'number' || !Number.isFinite(entry.lastAccessed)) continue
      const rec = sanitizeRecord(entry.record)
      if (!rec || seen.has(rec.knotId)) continue
      seen.add(rec.knotId)
      entries.push({ record: rec, lastAccessed: entry.lastAccessed })
    }
    return { version: 1, entries: entries.slice(-KNOTINFO_MAX_CACHE_ENTRIES) }
  } catch {
    return { version: 1, entries: [] }
  }
}

function writeCacheStore(store: CacheStore): { persisted: boolean; error?: string } {
  const storage = getStorage()
  if (!storage) return { persisted: false, error: 'Storage unavailable.' }

  let working = [...store.entries].sort((a, b) => a.lastAccessed - b.lastAccessed)
  if (working.length > KNOTINFO_MAX_CACHE_ENTRIES) {
    working = working.slice(working.length - KNOTINFO_MAX_CACHE_ENTRIES)
  }

  let serialized = JSON.stringify({ version: 1, entries: working })
  while (serialized.length > KNOTINFO_MAX_CACHE_BYTES && working.length > 1) {
    working = working.slice(Math.max(1, Math.floor(working.length / 2)))
    serialized = JSON.stringify({ version: 1, entries: working })
  }
  if (serialized.length > KNOTINFO_MAX_CACHE_BYTES) {
    return { persisted: false, error: 'KnotInfo entry exceeds cache size cap.' }
  }

  try {
    storage.setItem(KNOTINFO_CACHE_KEY, serialized)
    return { persisted: true }
  } catch (err) {
    // QuotaExceededError half-eviction retry (never overwrite cache with empty array)
    if (working.length <= 1) {
      return {
        persisted: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
    const half = working.slice(Math.ceil(working.length / 2))
    if (half.length === 0) {
      return {
        persisted: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
    try {
      storage.setItem(KNOTINFO_CACHE_KEY, JSON.stringify({ version: 1, entries: half }))
      return { persisted: true }
    } catch (retryErr) {
      return {
        persisted: false,
        error: retryErr instanceof Error ? retryErr.message : err instanceof Error ? err.message : String(err),
      }
    }
  }
}

export function getCachedKnotInfo(
  knotId: string,
  now = Date.now(),
): { record: KnotInfoRecord; fresh: boolean } | null {
  if (!isValidKnotId(knotId)) return null
  const store = readCacheStore()
  const idx = store.entries.findIndex(e => e.record.knotId === knotId)
  if (idx < 0) return null
  const found = store.entries[idx]
  found.lastAccessed = now
  writeCacheStore(store)
  const fresh = now - found.record.fetchedAt <= KNOTINFO_TTL_MS
  return {
    record: { ...found.record, source: 'cached' },
    fresh,
  }
}

export function saveCachedKnotInfo(
  record: KnotInfoRecord,
  now = Date.now(),
): { persisted: boolean; error?: string } {
  if (!isValidKnotId(record.knotId) || !record.name) {
    return { persisted: false, error: 'Invalid KnotInfo record.' }
  }
  const store = readCacheStore()
  const filtered = store.entries.filter(e => e.record.knotId !== record.knotId)
  filtered.push({
    record: { ...record, source: 'cached' },
    lastAccessed: now,
  })
  return writeCacheStore({ version: 1, entries: filtered })
}

export function getInitialKnotInfo(knotId: string, now = Date.now()): KnotInfoRecord | null {
  if (!isValidKnotId(knotId)) return null
  const cached = getCachedKnotInfo(knotId, now)
  if (cached) return cached.record
  return getOfflineKnotInfo(knotId)
}

let requestCounter = 0
function nextRequestId(): string {
  requestCounter += 1
  return `ki_${Date.now().toString(36)}_${requestCounter}`
}

export type SyncKnotInfoResult = {
  record: KnotInfoRecord | null
  persisted: boolean
  fromNetwork: boolean
  error?: string
}

export async function syncKnotInfo(
  knotId: string,
  options?: {
    force?: boolean
    transport?: KnotInfoTransport
    now?: number
  },
): Promise<SyncKnotInfoResult> {
  if (!isValidKnotId(knotId)) {
    return {
      record: null,
      persisted: true,
      fromNetwork: false,
      error: 'Invalid KnotInfo ID.',
    }
  }

  const now = options?.now ?? Date.now()
  const cached = getCachedKnotInfo(knotId, now)
  if (!options?.force && cached?.fresh) {
    return {
      record: cached.record,
      persisted: true,
      fromNetwork: false,
    }
  }

  const transport: KnotInfoTransport | null =
    options?.transport ??
    (desktopBridge.isDesktop
      ? (reqId, id) => desktopBridge.fetchKnotInfo(reqId, id)
      : null)

  // Web mode without desktop bridge or custom transport never fires unproxied cross-origin fetch().
  if (!transport) {
    return {
      record: cached?.record ?? getOfflineKnotInfo(knotId),
      persisted: true,
      fromNetwork: false,
    }
  }

  const requestId = nextRequestId()
  try {
    const response = await transport(requestId, knotId)
    if (response.requestId !== requestId || response.knotId !== knotId) {
      return {
        record: cached?.record ?? getOfflineKnotInfo(knotId),
        persisted: true,
        fromNetwork: false,
        error: 'Mismatched KnotInfo response correlation.',
      }
    }
    if (!response.ok || !response.html) {
      return {
        record: cached?.record ?? getOfflineKnotInfo(knotId),
        persisted: true,
        fromNetwork: false,
        error: response.error ?? 'KnotInfo fetch failed.',
      }
    }
    const parsed = parseKnotInfoHtml(response.html, knotId, now)
    if (!parsed) {
      // Never overwrite valid cache with empty/error/maintenance HTML.
      return {
        record: cached?.record ?? getOfflineKnotInfo(knotId),
        persisted: true,
        fromNetwork: false,
        error: 'KnotInfo page could not be parsed.',
      }
    }
    const saved = saveCachedKnotInfo(parsed, now)
    return {
      record: parsed,
      persisted: saved.persisted,
      fromNetwork: true,
      error: saved.error,
    }
  } catch (err) {
    return {
      record: cached?.record ?? getOfflineKnotInfo(knotId),
      persisted: true,
      fromNetwork: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export function createKnotInfoController() {
  let latestSeq = 0
  let currentKnotId: string | null = null

  return {
    setActiveKnot(knotId: string | null) {
      currentKnotId = knotId
      latestSeq += 1
      return latestSeq
    },
    async sync(
      knotId: string,
      onResolved: (result: SyncKnotInfoResult) => void,
      options?: { force?: boolean; transport?: KnotInfoTransport; now?: number },
    ) {
      currentKnotId = knotId
      const seq = ++latestSeq
      const res = await syncKnotInfo(knotId, options)
      if (seq === latestSeq && currentKnotId === knotId) {
        onResolved(res)
      }
      return res
    },
  }
}
