export const SIDEBAR_MIN_WIDTH = 220
export const SIDEBAR_DEFAULT_WIDTH = 280
export const SIDEBAR_MAX_WIDTH = 440
export const SIDEBAR_COLLAPSE_THRESHOLD = SIDEBAR_MIN_WIDTH / 2 // 110
export const SIDEBAR_EXPAND_THRESHOLD = SIDEBAR_MIN_WIDTH // 220
export const MIN_STAGE_WIDTH = 320

export const SIDEBAR_BUTTON_TRANSITION_MS = 240
export const SIDEBAR_DRAG_TRANSITION_MS = 90
export const SIDEBAR_GRAB_OFFSET_LIMIT = 8

export const SIDEBAR_STORAGE = 'isotopia.sidebar.v1'
export const SIDEBAR_WIDTH_STORAGE = 'isotopia.sidebar.width.v1'

export type SidebarDragState = {
  open: boolean
  width: number
  grabOffset?: number
}

export type SidebarDragEvent = 'resize' | 'collapse' | 'hold-collapsed' | 'expand'

export type SidebarDragStep = {
  open: boolean
  width: number
  grabOffset: number
  event: SidebarDragEvent
}

export type SidebarDragOptions = {
  maxWidth?: number
  grabOffset?: number
}

export type SidebarTransitionMode = 'button' | 'drag' | 'none'

export type SidebarDragTransitionDecision = {
  transitionMode: SidebarTransitionMode
  dragSnapActive: boolean
  startSnapTimer: boolean
}

export function getEffectiveMaxWidth(viewportWidth: number, rightPanelWidth: number): number {
  const safeViewport = Number.isFinite(viewportWidth) ? viewportWidth : 0
  const safeRight = Number.isFinite(rightPanelWidth) ? Math.max(0, rightPanelWidth) : 0
  const available = Math.floor(safeViewport - safeRight - MIN_STAGE_WIDTH)
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, available))
}

export function clampSidebarWidth(width: number, maxWidth: number = SIDEBAR_MAX_WIDTH): number {
  const upper = Number.isFinite(maxWidth)
    ? Math.max(SIDEBAR_MIN_WIDTH, Math.floor(maxWidth))
    : SIDEBAR_MAX_WIDTH
  if (!Number.isFinite(width)) {
    return Math.max(SIDEBAR_MIN_WIDTH, Math.min(upper, SIDEBAR_DEFAULT_WIDTH))
  }
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(upper, Math.round(width)))
}

export function clampGrabOffset(offset: number): number {
  if (!Number.isFinite(offset)) return 0
  return Math.max(-SIDEBAR_GRAB_OFFSET_LIMIT, Math.min(SIDEBAR_GRAB_OFFSET_LIMIT, offset))
}

export function computeSidebarGrabOffset(
  open: boolean,
  relativeX: number,
  renderedWidth: number,
): number {
  if (!open || !Number.isFinite(relativeX) || !Number.isFinite(renderedWidth)) {
    return 0
  }
  return clampGrabOffset(relativeX - renderedWidth)
}

export function resetSidebarGrabOffset(): number {
  return 0
}

export function stepSidebarDrag(
  state: SidebarDragState,
  relativeX: number,
  options: SidebarDragOptions = {},
): SidebarDragStep {
  const maxWidth =
    options.maxWidth !== undefined && Number.isFinite(options.maxWidth)
      ? Math.max(SIDEBAR_MIN_WIDTH, Math.floor(options.maxWidth))
      : SIDEBAR_MAX_WIDTH
  const preservedWidth = Number.isFinite(state.width)
    ? clampSidebarWidth(state.width, SIDEBAR_MAX_WIDTH)
    : SIDEBAR_DEFAULT_WIDTH
  const activeGrabOffset = state.open
    ? clampGrabOffset(options.grabOffset ?? state.grabOffset ?? 0)
    : 0

  if (!Number.isFinite(relativeX)) {
    return {
      open: state.open,
      width: preservedWidth,
      grabOffset: activeGrabOffset,
      event: state.open ? 'resize' : 'hold-collapsed',
    }
  }

  const effectiveX = relativeX - activeGrabOffset

  if (state.open) {
    if (effectiveX < SIDEBAR_COLLAPSE_THRESHOLD) {
      return {
        open: false,
        width: preservedWidth,
        grabOffset: resetSidebarGrabOffset(),
        event: 'collapse',
      }
    }
    return {
      open: true,
      width: clampSidebarWidth(effectiveX, maxWidth),
      grabOffset: activeGrabOffset,
      event: 'resize',
    }
  }

  if (effectiveX < SIDEBAR_EXPAND_THRESHOLD) {
    return {
      open: false,
      width: preservedWidth,
      grabOffset: resetSidebarGrabOffset(),
      event: 'hold-collapsed',
    }
  }

  return {
    open: true,
    width: clampSidebarWidth(effectiveX, maxWidth),
    grabOffset: resetSidebarGrabOffset(),
    event: 'expand',
  }
}

export function getDragStepTransition(
  event: SidebarDragEvent,
  dragSnapActive: boolean,
): SidebarDragTransitionDecision {
  if (event === 'collapse' || event === 'expand') {
    return {
      transitionMode: 'drag',
      dragSnapActive: true,
      startSnapTimer: true,
    }
  }
  if (dragSnapActive) {
    return {
      transitionMode: 'drag',
      dragSnapActive: true,
      startSnapTimer: false,
    }
  }
  return {
    transitionMode: 'none',
    dragSnapActive: false,
    startSnapTimer: false,
  }
}

export function getDragEndTransition(dragSnapActive: boolean): SidebarTransitionMode {
  return dragSnapActive ? 'drag' : 'button'
}

export function getDragSnapCompleteTransition(pointerHeld: boolean): {
  transitionMode: SidebarTransitionMode
  dragSnapActive: false
} {
  return {
    transitionMode: pointerHeld ? 'none' : 'button',
    dragSnapActive: false,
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

export function readSidebarOpen(defaultOpen: boolean = true): boolean {
  const storage = getStorage()
  if (!storage) return defaultOpen
  try {
    const raw = storage.getItem(SIDEBAR_STORAGE)
    if (typeof raw !== 'string') return defaultOpen
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'false' || normalized === '0' || normalized === 'closed') return false
    if (normalized === 'true' || normalized === '1' || normalized === 'open') return true
    return defaultOpen
  } catch {
    return defaultOpen
  }
}

export function writeSidebarOpen(open: boolean): boolean {
  const storage = getStorage()
  if (!storage) return false
  try {
    storage.setItem(SIDEBAR_STORAGE, open ? 'true' : 'false')
    return true
  } catch {
    return false
  }
}

export function readSidebarWidth(
  maxWidth: number = SIDEBAR_MAX_WIDTH,
  defaultWidth: number = SIDEBAR_DEFAULT_WIDTH,
): number {
  const fallback = clampSidebarWidth(defaultWidth, maxWidth)
  const storage = getStorage()
  if (!storage) return fallback
  try {
    const raw = storage.getItem(SIDEBAR_WIDTH_STORAGE)
    if (typeof raw !== 'string') return fallback
    const trimmed = raw.trim()
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return fallback
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback
    return clampSidebarWidth(parsed, maxWidth)
  } catch {
    return fallback
  }
}

export function writeSidebarWidth(
  width: number,
  maxWidth: number = SIDEBAR_MAX_WIDTH,
): boolean {
  if (!Number.isFinite(width)) return false
  const storage = getStorage()
  if (!storage) return false
  const clamped = clampSidebarWidth(width, maxWidth)
  try {
    storage.setItem(SIDEBAR_WIDTH_STORAGE, String(clamped))
    return true
  } catch {
    return false
  }
}
