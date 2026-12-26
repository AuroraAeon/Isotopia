export const THEME_STORAGE_KEY = 'isotopia.theme'

export type ThemeMode = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

export function getSystemTheme(): ResolvedTheme {
  if (typeof matchMedia === 'function') {
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

export function readThemeMode(): ThemeMode {
  try {
    if (typeof localStorage === 'undefined') return 'system'
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    if (stored === 'light' || stored === 'dark') return stored
    return 'system'
  } catch {
    return 'system'
  }
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === 'light' || mode === 'dark') return mode
  return getSystemTheme()
}

export function applyThemeMode(mode: ThemeMode): ResolvedTheme {
  if (typeof document !== 'undefined') {
    const meta = document.querySelector('meta[name="color-scheme"]')
    if (meta) {
      meta.setAttribute('content', mode === 'system' ? 'light dark' : mode)
    }
    const root = document.documentElement
    if (root) {
      if (mode === 'light' || mode === 'dark') {
        root.dataset.theme = mode
      } else {
        delete root.dataset.theme
      }
    }
  }
  return resolveTheme(mode)
}

export function setThemeMode(mode: ThemeMode): {
  mode: ThemeMode
  resolved: ResolvedTheme
  persisted: boolean
} {
  const resolved = applyThemeMode(mode)
  let persisted = false
  try {
    if (typeof localStorage !== 'undefined') {
      if (mode === 'system') {
        localStorage.removeItem(THEME_STORAGE_KEY)
      } else {
        localStorage.setItem(THEME_STORAGE_KEY, mode)
      }
      persisted = true
    }
  } catch {
    persisted = false
  }
  return { mode, resolved, persisted }
}

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  if (mode === 'system') return 'light'
  if (mode === 'light') return 'dark'
  return 'system'
}

export function subscribeTheme(
  onChange: (mode: ThemeMode, resolved: ResolvedTheme) => void,
): () => void {
  if (typeof window === 'undefined') return () => {}

  const sync = () => {
    const mode = readThemeMode()
    const resolved = applyThemeMode(mode)
    onChange(mode, resolved)
  }

  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === THEME_STORAGE_KEY) {
      sync()
    }
  }

  window.addEventListener('storage', onStorage)

  let mq: MediaQueryList | null = null
  const onMedia = () => {
    // Do NOT delete explicit stored pins when OS theme coincides with them.
    const mode = readThemeMode()
    const resolved = applyThemeMode(mode)
    onChange(mode, resolved)
  }
  if (typeof matchMedia === 'function') {
    mq = matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', onMedia)
  }

  return () => {
    window.removeEventListener('storage', onStorage)
    mq?.removeEventListener('change', onMedia)
  }
}
