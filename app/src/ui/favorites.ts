export const LIBRARY_STORAGE_KEY = 'isotopia.library.v1'
export const MAX_LIBRARY_BYTES = 262_144 // 256 KiB
export const MAX_GROUPS = 100
export const MAX_GROUP_NAME_LENGTH = 60
export const MAX_KEY_LENGTH = 128

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export type KnotGroup = {
  id: string
  name: string
  items: string[]
  createdAt: number
}

export type LibraryStore = {
  version: 1
  favorites: string[]
  groups: KnotGroup[]
}

export type LibraryResult = {
  store: LibraryStore
  persisted: boolean
  error?: string
}

export function emptyLibraryStore(): LibraryStore {
  return { version: 1, favorites: [], groups: [] }
}

function hasForbiddenOwnKey(obj: object): boolean {
  for (const key of FORBIDDEN_KEYS) {
    if (Object.hasOwn(obj, key)) return true
  }
  return false
}

export function isValidLibraryKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    key.length <= MAX_KEY_LENGTH &&
    !FORBIDDEN_KEYS.has(key)
  )
}

function dedupeKeys(keys: unknown): string[] | null {
  if (!Array.isArray(keys)) return null
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of keys) {
    if (!isValidLibraryKey(item)) return null
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

function cloneStore(store: LibraryStore): LibraryStore {
  return {
    version: 1,
    favorites: [...store.favorites],
    groups: store.groups.map(g => ({
      id: g.id,
      name: g.name,
      items: [...g.items],
      createdAt: g.createdAt,
    })),
  }
}

export function parseLibraryStore(raw: string): LibraryStore | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_LIBRARY_BYTES) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  if (hasForbiddenOwnKey(parsed)) {
    return null
  }
  const obj = parsed as Record<string, unknown>
  if (
    !Object.hasOwn(obj, 'version') ||
    !Object.hasOwn(obj, 'favorites') ||
    !Object.hasOwn(obj, 'groups') ||
    obj.version !== 1
  ) {
    return null
  }

  const favorites = dedupeKeys(obj.favorites)
  if (!favorites) return null

  if (!Array.isArray(obj.groups) || obj.groups.length > MAX_GROUPS) {
    return null
  }

  const seenGroupIds = new Set<string>()
  const groups: KnotGroup[] = []
  for (const entry of obj.groups) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return null
    }
    if (hasForbiddenOwnKey(entry)) {
      return null
    }
    const g = entry as Record<string, unknown>
    if (
      !Object.hasOwn(g, 'id') ||
      !Object.hasOwn(g, 'name') ||
      !Object.hasOwn(g, 'items') ||
      !Object.hasOwn(g, 'createdAt')
    ) {
      return null
    }
    if (
      typeof g.id !== 'string' ||
      g.id.length === 0 ||
      g.id.length > MAX_KEY_LENGTH ||
      FORBIDDEN_KEYS.has(g.id) ||
      seenGroupIds.has(g.id)
    ) {
      return null
    }
    if (typeof g.name !== 'string') return null
    const name = g.name.trim()
    if (name.length === 0 || name.length > MAX_GROUP_NAME_LENGTH) return null
    const items = dedupeKeys(g.items)
    if (!items) return null
    if (typeof g.createdAt !== 'number' || !Number.isFinite(g.createdAt) || g.createdAt < 0) {
      return null
    }
    seenGroupIds.add(g.id)
    groups.push({
      id: g.id,
      name,
      items,
      createdAt: g.createdAt,
    })
  }

  return { version: 1, favorites, groups }
}

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

export function readLibraryStore(): LibraryResult {
  const storage = getStorage()
  if (!storage) {
    return { store: emptyLibraryStore(), persisted: false, error: 'Storage unavailable.' }
  }
  try {
    const raw = storage.getItem(LIBRARY_STORAGE_KEY)
    if (!raw) {
      return { store: emptyLibraryStore(), persisted: true }
    }
    const parsed = parseLibraryStore(raw)
    if (!parsed) {
      return { store: emptyLibraryStore(), persisted: false, error: 'Stored library data was invalid.' }
    }
    return { store: parsed, persisted: true }
  } catch (err) {
    return {
      store: emptyLibraryStore(),
      persisted: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export function writeLibraryStore(store: LibraryStore): LibraryResult {
  const sanitized = parseLibraryStore(JSON.stringify(store))
  if (!sanitized) {
    return {
      store: cloneStore(store),
      persisted: false,
      error: 'Library store exceeds schema limits or contains invalid fields.',
    }
  }
  const serialized = JSON.stringify(sanitized)
  if (serialized.length > MAX_LIBRARY_BYTES) {
    return {
      store: sanitized,
      persisted: false,
      error: 'Library store exceeds 256 KiB limit.',
    }
  }
  const storage = getStorage()
  if (!storage) {
    return { store: sanitized, persisted: false, error: 'Storage unavailable.' }
  }
  try {
    storage.setItem(LIBRARY_STORAGE_KEY, serialized)
    return { store: sanitized, persisted: true }
  } catch (err) {
    return {
      store: sanitized,
      persisted: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

function resolveCurrent(current?: LibraryStore): LibraryStore {
  return current ? cloneStore(current) : readLibraryStore().store
}

export function isFavorite(store: LibraryStore, key: string): boolean {
  return isValidLibraryKey(key) && store.favorites.includes(key)
}

export function toggleFavorite(key: string, current?: LibraryStore): LibraryResult {
  const store = resolveCurrent(current)
  if (!isValidLibraryKey(key)) {
    return { store, persisted: false, error: 'Invalid knot key.' }
  }
  const idx = store.favorites.indexOf(key)
  if (idx >= 0) {
    store.favorites.splice(idx, 1)
  } else {
    store.favorites.push(key)
  }
  return writeLibraryStore(store)
}

function nextGroupId(store: LibraryStore): string {
  const existing = new Set(store.groups.map(g => g.id))
  const base = 'grp_' + Date.now().toString(36)
  if (!existing.has(base)) return base
  let counter = 1
  while (existing.has(`${base}_${counter}`)) counter++
  return `${base}_${counter}`
}

export function createGroup(
  name: string,
  current?: LibraryStore,
): LibraryResult & { group?: KnotGroup } {
  const store = resolveCurrent(current)
  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (!trimmed) {
    return { store, persisted: false, error: 'Group name cannot be empty.' }
  }
  if (trimmed.length > MAX_GROUP_NAME_LENGTH) {
    return { store, persisted: false, error: `Group name exceeds ${MAX_GROUP_NAME_LENGTH} characters.` }
  }
  if (store.groups.length >= MAX_GROUPS) {
    return { store, persisted: false, error: `Maximum of ${MAX_GROUPS} groups reached.` }
  }
  const group: KnotGroup = {
    id: nextGroupId(store),
    name: trimmed,
    items: [],
    createdAt: Date.now(),
  }
  store.groups.push(group)
  const written = writeLibraryStore(store)
  return { ...written, group: written.store.groups.find(g => g.id === group.id) ?? group }
}

export function renameGroup(id: string, name: string, current?: LibraryStore): LibraryResult {
  const store = resolveCurrent(current)
  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (!trimmed) {
    return { store, persisted: false, error: 'Group name cannot be empty.' }
  }
  if (trimmed.length > MAX_GROUP_NAME_LENGTH) {
    return { store, persisted: false, error: `Group name exceeds ${MAX_GROUP_NAME_LENGTH} characters.` }
  }
  const group = store.groups.find(g => g.id === id)
  if (!group) {
    return { store, persisted: false, error: 'Group not found.' }
  }
  group.name = trimmed
  return writeLibraryStore(store)
}

export function deleteGroup(id: string, current?: LibraryStore): LibraryResult {
  const store = resolveCurrent(current)
  const next = store.groups.filter(g => g.id !== id)
  if (next.length === store.groups.length) {
    return { store, persisted: false, error: 'Group not found.' }
  }
  store.groups = next
  return writeLibraryStore(store)
}

export function toggleGroupMember(groupId: string, key: string, current?: LibraryStore): LibraryResult {
  const store = resolveCurrent(current)
  if (!isValidLibraryKey(key)) {
    return { store, persisted: false, error: 'Invalid knot key.' }
  }
  const group = store.groups.find(g => g.id === groupId)
  if (!group) {
    return { store, persisted: false, error: 'Group not found.' }
  }
  const idx = group.items.indexOf(key)
  if (idx >= 0) {
    group.items.splice(idx, 1)
  } else {
    group.items.push(key)
  }
  return writeLibraryStore(store)
}
