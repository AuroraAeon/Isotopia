import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react'
import {
  ArrowDownToLine,
  CircleHelp,
  FolderOpen,
  Languages,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Redo2,
  Sun,
  SunMoon,
  Undo2,
} from 'lucide-react'
import { desktopBridge, type WindowState } from '../platform/desktopBridge.ts'
import { Icon, type T } from './Controls.tsx'
import type { ResolvedTheme, ThemeMode } from './theme.ts'

export type TitleBarProps = {
  t: T
  cn: boolean
  isDesktop: boolean
  windowState: WindowState
  sidebarOpen: boolean
  onToggleSidebar: () => void
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  storage: boolean
  themeMode?: ThemeMode
  resolvedTheme?: ResolvedTheme
  onCycleTheme?: () => void
  onToggleLang: () => void
  onOpenHelp: () => void
  onOpenProject: () => void
  canExport: boolean
  onOpenExport: () => void
  onMinimize?: () => void
  onToggleMaximize?: () => void
  onCloseWindow?: () => void
}

const INTERACTIVE_SELECTOR = 'button, input, select, a, [data-no-drag]'
const DRAG_THRESHOLD_PX = 3

function isNonDraggableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false
  return Boolean((target as Element).closest(INTERACTIVE_SELECTOR))
}

function IsotopiaLogo() {
  return (
    <svg
      viewBox="0 0 44 44"
      className="logo"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {[0, 120, 240].map(angle => (
        <path
          key={angle}
          transform={'rotate(' + angle + ' 22 22)'}
          d="M12 24C7 13 13 3 22 3S37 14 32 24Q30 28 25 31"
        />
      ))}
    </svg>
  )
}

function WinMinimizeGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
      <path d="M1 5h8" />
    </svg>
  )
}

function WinMaximizeGlyph({ maximized }: { maximized: boolean }) {
  return maximized ? (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
      <path d="M3 2.5V1.5h5.5V7H7.5" />
      <rect x="1.5" y="2.5" width="6" height="6" />
    </svg>
  ) : (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
      <rect x="1.5" y="1.5" width="7" height="7" />
    </svg>
  )
}

function WinCloseGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" aria-hidden="true">
      <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
    </svg>
  )
}

export function TitleBar({
  t,
  cn,
  isDesktop,
  windowState,
  sidebarOpen,
  onToggleSidebar,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  storage,
  themeMode = 'system',
  resolvedTheme = 'light',
  onCycleTheme,
  onToggleLang,
  onOpenHelp,
  onOpenProject,
  canExport,
  onOpenExport,
  onMinimize = () => desktopBridge.minimize(),
  onToggleMaximize = () => desktopBridge.toggleMaximize(),
  onCloseWindow = () => desktopBridge.close(),
}: TitleBarProps) {
  const dragRef = useRef<{ x0: number; y0: number; pointerId: number } | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)

  const clearDragTracking = () => {
    dragRef.current = null
    cleanupRef.current?.()
    cleanupRef.current = null
  }

  useEffect(() => clearDragTracking, [])

  const handlePointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || e.detail !== 1) return
    if (isNonDraggableTarget(e.target)) return
    clearDragTracking()

    const state = { x0: e.clientX, y0: e.clientY, pointerId: e.pointerId }
    dragRef.current = state

    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return

    const onMove = (ev: PointerEvent) => {
      const current = dragRef.current
      if (!current || ev.pointerId !== current.pointerId) return
      if ((ev.buttons & 1) === 0) {
        clearDragTracking()
        return
      }
      if (Math.hypot(ev.clientX - current.x0, ev.clientY - current.y0) > DRAG_THRESHOLD_PX) {
        clearDragTracking()
        desktopBridge.startDrag()
      }
    }

    const onEnd = (ev: PointerEvent) => {
      if (dragRef.current && ev.pointerId === dragRef.current.pointerId) {
        clearDragTracking()
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
    cleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
    }
  }

  const handleDoubleClick = (e: ReactMouseEvent<HTMLElement>) => {
    if (isNonDraggableTarget(e.target)) return
    onToggleMaximize()
  }

  const sidebarLabel = sidebarOpen
    ? t('Collapse library sidebar', '收起纽结导航栏')
    : t('Expand library sidebar', '展开纽结导航栏')

  const themeLabel =
    themeMode === 'light'
      ? t('Theme: Light (switch to dark)', '主题：浅色（切换深色）')
      : themeMode === 'dark'
        ? t('Theme: Dark (follow system)', '主题：深色（跟随系统）')
        : t(
            `Theme: System (${resolvedTheme === 'dark' ? 'dark' : 'light'}, switch to light)`,
            `主题：跟随系统（当前${resolvedTheme === 'dark' ? '深色' : '浅色'}，切换浅色）`,
          )

  return (
    <header
      className="top titlebar"
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
    >
      <div className="titlebar-left">
        <button
          type="button"
          className="icon sidebar-toggle"
          aria-expanded={sidebarOpen}
          aria-controls="knot-sidebar"
          aria-label={sidebarLabel}
          title={sidebarLabel}
          onClick={onToggleSidebar}
        >
          {sidebarOpen ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
        </button>
        <div className="brand">
          <IsotopiaLogo />
          <span>Isotopia</span>
        </div>
        <div className="undo">
          <Icon disabled={!canUndo} label={t('Undo', '撤销')} onClick={onUndo}>
            <Undo2 />
          </Icon>
          <Icon disabled={!canRedo} label={t('Redo', '重做')} onClick={onRedo}>
            <Redo2 />
          </Icon>
        </div>
      </div>

      <div className="titlebar-drag" data-drag-region="true" aria-hidden="true" />

      <div className="top-end">
        {!storage && <span role="status">{t('Autosave off', '未自动保存')}</span>}
        {onCycleTheme && (
          <Icon
            label={themeLabel}
            data-theme-mode={themeMode}
            onClick={onCycleTheme}
          >
            {themeMode === 'light' ? <Sun /> : themeMode === 'dark' ? <Moon /> : <SunMoon />}
          </Icon>
        )}
        <Icon label={cn ? 'English' : '简体中文'} onClick={onToggleLang}>
          <Languages />
        </Icon>
        <Icon label={t('Help', '帮助')} onClick={onOpenHelp}>
          <CircleHelp />
        </Icon>
        <Icon label={t('Open project', '打开工程')} onClick={onOpenProject}>
          <FolderOpen />
        </Icon>
        <button
          type="button"
          className="solid"
          disabled={!canExport}
          onClick={onOpenExport}
        >
          <ArrowDownToLine />
          <span>{t('Export', '导出')}</span>
        </button>

        {isDesktop && (
          <div className="win-controls" data-no-drag="true" role="group" aria-label={t('Window controls', '窗口控制')}>
            <button
              type="button"
              className="win-btn"
              aria-label={t('Minimize', '最小化')}
              title={t('Minimize', '最小化')}
              onClick={onMinimize}
            >
              <WinMinimizeGlyph />
            </button>
            <button
              type="button"
              className="win-btn"
              aria-label={windowState.maximized ? t('Restore', '还原') : t('Maximize', '最大化')}
              title={windowState.maximized ? t('Restore', '还原') : t('Maximize', '最大化')}
              onClick={onToggleMaximize}
            >
              <WinMaximizeGlyph maximized={windowState.maximized} />
            </button>
            <button
              type="button"
              className="win-btn win-close"
              aria-label={t('Close window', '关闭窗口')}
              title={t('Close', '关闭')}
              onClick={onCloseWindow}
            >
              <WinCloseGlyph />
            </button>
          </div>
        )}
      </div>
    </header>
  )
}
