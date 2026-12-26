export type WindowState = {
  maximized: boolean
  fullscreen: boolean
}

export type ExternalKnotInfoTarget = 'results' | 'diagram'

export type KnotInfoFetchResult = {
  requestId: string
  knotId: string
  ok: boolean
  html?: string
  error?: string
  status?: number
}

export type HostBridgeEvent =
  | { type: 'window:state'; maximized: boolean; fullscreen: boolean }
  | { type: 'knotinfo:result'; requestId: string; knotId: string; ok: boolean; html?: string; error?: string; status?: number }

declare global {
  interface Window {
    __ISOTOPIA_DESKTOP__?: boolean
    ipc?: {
      postMessage: (message: string) => void
    }
  }
}

export const KNOT_ID_RE = /^(?:0_1|[1-9]\d*_\d+)$/
export const HOST_EVENT_NAME = 'isotopia:host'

export function isValidKnotId(knotId: unknown): knotId is string {
  return typeof knotId === 'string' && KNOT_ID_RE.test(knotId)
}

export function validateKnotId(knotId: string): string {
  if (!isValidKnotId(knotId)) {
    throw new Error(`Invalid KnotInfo ID: ${String(knotId)}`)
  }
  return knotId
}

export function buildKnotInfoUrl(target: ExternalKnotInfoTarget, knotId: string): string {
  const id = validateKnotId(knotId)
  if (target === 'diagram' && id !== '0_1') {
    return `https://knotinfo.org/diagram_display.php?${id}`
  }
  return `https://knotinfo.org/results.php?searchmode=singleknot&submittype=singleknot&singleknot=${id}`
}

export function isDesktopHost(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.__ISOTOPIA_DESKTOP__ === true || typeof window.ipc?.postMessage === 'function')
  )
}

function postCommand(payload: Record<string, unknown>): boolean {
  if (!isDesktopHost() || typeof window === 'undefined') return false
  const post = window.ipc?.postMessage
  if (typeof post !== 'function') return false
  try {
    post(JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

export interface DesktopBridge {
  readonly isDesktop: boolean
  notifyAppReady: () => boolean
  reportProgress: (percent: number, stage: string) => boolean
  startDrag: () => boolean
  minimize: () => boolean
  toggleMaximize: () => boolean
  close: () => boolean
  queryWindowState: () => boolean
  subscribeWindowState: (cb: (state: WindowState) => void) => () => void
  fetchKnotInfo: (requestId: string, knotId: string, timeoutMs?: number) => Promise<KnotInfoFetchResult>
  openExternalKnotInfo: (target: ExternalKnotInfoTarget, knotId: string) => boolean
}

export const desktopBridge: DesktopBridge = {
  get isDesktop() {
    return isDesktopHost()
  },

  notifyAppReady() {
    return postCommand({ type: 'app:ready' })
  },

  reportProgress(percent: number, stage: string) {
    const clamped = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : 0
    return postCommand({ type: 'app:progress', percent: clamped, stage: String(stage ?? '') })
  },

  startDrag() {
    return postCommand({ type: 'window:drag' })
  },

  minimize() {
    return postCommand({ type: 'window:minimize' })
  },

  toggleMaximize() {
    return postCommand({ type: 'window:toggleMaximize' })
  },

  close() {
    return postCommand({ type: 'window:close' })
  },

  queryWindowState() {
    return postCommand({ type: 'window:queryState' })
  },

  subscribeWindowState(cb: (state: WindowState) => void) {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return () => {}
    }
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail
      if (!detail || typeof detail !== 'object') return
      const msg = detail as Record<string, unknown>
      if (msg.type === 'window:state') {
        cb({
          maximized: Boolean(msg.maximized),
          fullscreen: Boolean(msg.fullscreen),
        })
      }
    }
    window.addEventListener(HOST_EVENT_NAME, handler)
    return () => {
      window.removeEventListener(HOST_EVENT_NAME, handler)
    }
  },

  fetchKnotInfo(requestId: string, knotId: string, timeoutMs = 8500): Promise<KnotInfoFetchResult> {
    if (!isValidKnotId(knotId)) {
      return Promise.resolve({
        requestId,
        knotId: String(knotId ?? ''),
        ok: false,
        error: 'Invalid KnotInfo ID.',
      })
    }
    if (typeof requestId !== 'string' || !requestId) {
      return Promise.resolve({
        requestId: String(requestId ?? ''),
        knotId,
        ok: false,
        error: 'Invalid requestId.',
      })
    }
    if (!isDesktopHost() || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return Promise.resolve({
        requestId,
        knotId,
        ok: false,
        error: 'Desktop host bridge is unavailable.',
      })
    }

    return new Promise<KnotInfoFetchResult>(resolve => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const cleanup = () => {
        window.removeEventListener(HOST_EVENT_NAME, onHostEvent)
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
      }

      const finish = (result: KnotInfoFetchResult) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      }

      const onHostEvent = (event: Event) => {
        const detail = (event as CustomEvent<unknown>).detail
        if (!detail || typeof detail !== 'object') return
        const msg = detail as Record<string, unknown>
        if (
          msg.type === 'knotinfo:result' &&
          msg.requestId === requestId &&
          msg.knotId === knotId
        ) {
          finish({
            requestId,
            knotId,
            ok: Boolean(msg.ok),
            html: typeof msg.html === 'string' ? msg.html : undefined,
            error: typeof msg.error === 'string' ? msg.error : undefined,
            status: typeof msg.status === 'number' ? msg.status : undefined,
          })
        }
      }

      window.addEventListener(HOST_EVENT_NAME, onHostEvent)
      timer = setTimeout(() => {
        finish({
          requestId,
          knotId,
          ok: false,
          error: 'KnotInfo request timed out.',
        })
      }, Math.max(100, timeoutMs))

      if (!postCommand({ type: 'knotinfo:fetch', requestId, knotId })) {
        finish({
          requestId,
          knotId,
          ok: false,
          error: 'Failed to dispatch desktop IPC command.',
        })
      }
    })
  },

  openExternalKnotInfo(target: ExternalKnotInfoTarget, knotId: string): boolean {
    if ((target !== 'results' && target !== 'diagram') || !isValidKnotId(knotId)) {
      return false
    }
    if (isDesktopHost()) {
      return postCommand({ type: 'external:open', target, knotId })
    }
    if (typeof window === 'undefined' || typeof window.open !== 'function') {
      return false
    }
    try {
      const url = buildKnotInfoUrl(target, knotId)
      window.open(url, '_blank', 'noopener,noreferrer')
      return true
    } catch {
      return false
    }
  },
}
