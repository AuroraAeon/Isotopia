import {
  useRef,
  useState,
  useEffect,
  useMemo,
  useLayoutEffect,
  useCallback,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  Box, ChevronsLeft, ChevronsRight, CircleHelp, Copy,
  Focus, Grid2x2, Maximize2, Minimize2, Minus, Orbit,
  Pause, Plus, RotateCcw, Scan, UnfoldHorizontal, Waypoints, X,
} from 'lucide-react'
import { parse, BraidError, code, type Braid } from './math/braid.ts'
import type { Invariants } from './math/invariants.ts'
import { Viewer } from './view/engine.ts'
import type { TransitionReason } from './view/particles.ts'
import type { Geometry } from './mesh/buffers.ts'
import { defaults, normalizeLayout, type Shape, type SurfaceInfo } from './mesh/model.ts'
import { initialLook, paper, still, type Ride, type Look, type RenderMetrics, type ViewAction } from './view/style.ts'
import { desktopBridge, type WindowState } from './platform/desktopBridge.ts'
import { useJob, type Built, type JobHint } from './ui/jobs.ts'
import { bandsearchRecord, entryOf, example, readProject, type Project, nameOf, knotId, download, wavefront } from './ui/data.ts'
import { Diagram, Group, Icon, Modal, Tabs, Torus, type T } from './ui/Controls.tsx'
import { findCatalogItemByWord } from './ui/knotFilter.ts'
import { KnotSidebar } from './ui/KnotSidebar.tsx'
import { MathFormula } from './ui/MathFormula.tsx'
import { MathPanel } from './ui/MathPanel.tsx'
import { OrientationGizmo } from './ui/OrientationGizmo.tsx'
import { Display, ShapePanel, Output, RidePanel, type ExportType } from './ui/Panels.tsx'
import {
  applyThemeMode,
  nextThemeMode,
  readThemeMode,
  resolveTheme,
  setThemeMode,
  subscribeTheme,
  type ResolvedTheme,
  type ThemeMode,
} from './ui/theme.ts'
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_DRAG_TRANSITION_MS,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  clampSidebarWidth,
  computeSidebarGrabOffset,
  getDragEndTransition,
  getDragSnapCompleteTransition,
  getDragStepTransition,
  getEffectiveMaxWidth,
  readSidebarOpen,
  readSidebarWidth,
  stepSidebarDrag,
  writeSidebarOpen,
  writeSidebarWidth,
  type SidebarTransitionMode,
} from './ui/sidebarResize.ts'
import { TitleBar } from './ui/TitleBar.tsx'

type Overlay = 'help' | 'export' | null
const STORAGE = 'isotopia.project.v1'
const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.4.2'
function read(key: string) { try { return localStorage.getItem(key) } catch { return null } }
function restore() {
  try {
    const saved = read(STORAGE)
    if (saved) return readProject(saved)
    return example
  } catch { return example }
}
function inspect(raw: string): { b?: Braid; error?: string } {
  try {
    return { b: parse(raw) }
  } catch (e) {
    if (e instanceof BraidError) {
      const loc = e.kind === 'topology' && e.bandIndex !== undefined
        ? '#' + (e.offset + 1) + ' (band ' + (e.bandIndex + 1) + ')'
        : '#' + (e.offset + 1)
      return { error: loc + ' · ' + e.message }
    }
    return { error: String(e) }
  }
}

const translations: Record<string, string> = {
  'Figure eight': '八字结', Trefoil: '三叶结', Unknot: '平凡结', 'Two rings': '分离双环',
  'Hopf link': '霍普夫链环', Whitehead: '怀特黑德链环', 'Borromean rings': '博罗米安环',
  'Custom knot': '自定义纽结', 'Custom link': '自定义链环', '5-foil': '五叶结',
  '7-foil': '七叶结', '4-foil': '四叶链环', '6-foil': '六叶链环',
}
const layoutNames = ['层叠盘', '双圆盘 + 辫', '圆顶', '环形辫', '扇形', '花瓣', '带状', '鼓形']
const kinds = ['Classic', 'Disk-band', 'Domes', 'Circular braid', 'Fan', 'Petals', 'Ribbon', 'Drum']

function formatBytes(bytes: number) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(2) + ' MiB'
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KiB'
  return bytes + ' B'
}

export default function App() {
  const [cn, language] = useState(() => {
    const saved = read('isotopia.lang')
    if (saved) return saved !== 'en'
    return (typeof navigator !== 'undefined' ? navigator.language : '').toLowerCase().startsWith('zh')
  })
  const t: T = (en, zh) => cn ? zh : en
  const [doc, write] = useState<Project>(restore)
  const { raw, shape: s, look: l, reduced } = doc
  const [prev, past] = useState<Project[]>([])
  const [next, future] = useState<Project[]>([])
  const last = useRef({ key: '', at: 0 })
  const [tab, setTab] = useState(0)
  const [overlay, open] = useState<Overlay>(null)
  const [focus, hide] = useState(false)
  const [spin, setSpin] = useState(false)
  const [r, ride] = useState<Ride>(still)
  const [zoom, setZoom] = useState(100)
  const [engine, backend] = useState('')
  const [renderMetrics, setRenderMetrics] = useState<RenderMetrics | undefined>(undefined)
  const [alert, msg] = useState('')
  const [busy, working] = useState(false)
  const [mounted, remount] = useState(0)
  const [failure, fail] = useState('')
  const [band, select] = useState(-1)
  const [storage, setStorage] = useState(true)
  const [lastGood, setLastGood] = useState<{ word: string; built: Built } | undefined>(undefined)
  const [userInvalidFallback, setUserInvalidFallback] = useState(false)
  const [interactedBraid, setInteractedBraid] = useState(false)
  const [blurredBraid, setBlurredBraid] = useState(false)
  const [liveError, setLiveError] = useState('')
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
  const [themeMode, setThemeModeState] = useState<ThemeMode>(() => readThemeMode())
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() => resolveTheme(readThemeMode()))
  const [isDesktop, setIsDesktop] = useState(() => desktopBridge.isDesktop)
  const [windowState, setWindowState] = useState<WindowState>({ maximized: false, fullscreen: false })
  const [viewerInstance, setViewerInstance] = useState<Viewer | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (typeof window === 'undefined') return false
    const narrow = typeof matchMedia === 'function' && matchMedia('(max-width: 850px)').matches
    if (narrow) return false
    return readSidebarOpen(true)
  })
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    readSidebarWidth(SIDEBAR_MAX_WIDTH, SIDEBAR_DEFAULT_WIDTH),
  )
  const [maxSidebarWidth, setMaxSidebarWidth] = useState(SIDEBAR_MAX_WIDTH)
  const [sidebarTransition, setSidebarTransition] = useState<SidebarTransitionMode>('button')
  const [sidebarDragging, setSidebarDragging] = useState(false)

  const file = useRef<HTMLInputElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const ref = useRef<Viewer | null>(null)
  const mainRef = useRef<HTMLElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const resizerRef = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLDivElement>(null)
  const braidInput = useRef<HTMLInputElement>(null)
  const [full, setFull] = useState(false)
  const committedSpecRef = useRef<{
    word: string
    reduced: boolean
    layout: string
    shape: Shape
    model: Geometry
    surface?: SurfaceInfo
  } | null>(null)
  const pendingReasonRef = useRef<TransitionReason>('none')
  const readySentRef = useRef(false)
  const noteTimer = useRef(0)

  const sidebarOpenRef = useRef(sidebarOpen)
  sidebarOpenRef.current = sidebarOpen
  const sidebarWidthRef = useRef(sidebarWidth)
  sidebarWidthRef.current = sidebarWidth
  const maxSidebarWidthRef = useRef(maxSidebarWidth)
  maxSidebarWidthRef.current = maxSidebarWidth
  const focusRef = useRef(focus)
  focusRef.current = focus

  const dragSessionRef = useRef<{
    active: boolean
    pointerId: number
    grabOffset: number
    open: boolean
    width: number
  }>({
    active: false,
    pointerId: -1,
    grabOffset: 0,
    open: sidebarOpen,
    width: sidebarWidth,
  })
  const dragSnapActiveRef = useRef(false)
  const snapTimerRef = useRef(0)
  const dragCleanupRef = useRef<(() => void) | null>(null)

  const clearSnapTimer = useCallback(() => {
    if (snapTimerRef.current) {
      window.clearTimeout(snapTimerRef.current)
      snapTimerRef.current = 0
    }
  }, [])

  const completeDragSnap = useCallback(() => {
    clearSnapTimer()
    if (!dragSnapActiveRef.current) return
    dragSnapActiveRef.current = false
    const { transitionMode } = getDragSnapCompleteTransition(dragSessionRef.current.active)
    setSidebarTransition(transitionMode)
  }, [clearSnapTimer])

  const startDragSnapTimer = useCallback(() => {
    clearSnapTimer()
    snapTimerRef.current = window.setTimeout(() => {
      snapTimerRef.current = 0
      completeDragSnap()
    }, SIDEBAR_DRAG_TRANSITION_MS + 5)
  }, [clearSnapTimer, completeDragSnap])

  const updateMaxSidebarWidth = useCallback(() => {
    const mainEl = mainRef.current
    if (!mainEl) return
    const mainWidth = mainEl.getBoundingClientRect().width
    if (mainWidth <= 0) return
    const panelWidth = focusRef.current ? 0 : (panelRef.current?.offsetWidth ?? 0)
    const nextMax = getEffectiveMaxWidth(mainWidth, panelWidth)
    maxSidebarWidthRef.current = nextMax
    setMaxSidebarWidth(prev => (prev === nextMax ? prev : nextMax))
  }, [])

  const { b, error } = useMemo(() => inspect(raw), [raw])
  const entry = b && entryOf(b)
  const catalogItem = useMemo(() => (b ? findCatalogItemByWord(b.word) : undefined), [b])
  const activeKey = entry?.id ?? catalogItem?.key ?? ''
  const activeKnotInfoId = entry?.id ?? (b?.word === '' ? '0_1' : catalogItem?.knotInfoId ?? null)
  const title = b ? nameOf(b) : ''
  const committed = committedSpecRef.current
  const currentLayout = normalizeLayout(s.layout as string)
  const committedLayout = committed ? normalizeLayout(committed.layout) : undefined
  const isLayoutChange =
    Boolean(committed) &&
    committed!.word === (b?.word ?? '') &&
    committed!.reduced === reduced &&
    committedLayout !== currentLayout
  const liveMorphPose = isLayoutChange ? ref.current?.getCurrentMorphPose() : undefined
  const jobHint: JobHint | undefined = committed
    ? {
        ...(isLayoutChange
          ? liveMorphPose
            ? { fromPose: liveMorphPose }
            : { fromShape: committed.shape }
          : null),
        ...(committed.surface ? { prevSurface: committed.surface, prevReduced: committed.reduced } : null),
      }
    : undefined
  const inv = useJob<Invariants>('math', b?.generators ? b.word : null)
  const job = useJob<Built>('shape', b?.word ?? null, s, reduced, entry?.genus, jobHint)

  useEffect(() => {
    if (job.result && b) setLastGood({ word: b.word, built: job.result })
  }, [job.result, b])

  const built = job.result ?? lastGood?.built
  const g = built?.g
  const tabs = [t('Braid', '辫词'), t('Shape', '造型'), t('Display', '显示'), t('Math', '数学'), t('Ride', '漫游')]
  const runtimeError = job.error || failure
  const previewReady = !!g && !runtimeError

  function note(a: string) {
    clearTimeout(noteTimer.current)
    msg(a)
    noteTimer.current = window.setTimeout(() => msg(''), 4000)
  }

  function change(p: Partial<Project>, key = '') {
    const time = performance.now()
    if (!key || key !== last.current.key || time - last.current.at > 550) past(v => [...v.slice(-49), doc])
    last.current = { key, at: time }
    future([])
    write(v => ({ ...v, ...p }))
  }

  function setShape(p: Partial<Shape>) { change({ shape: { ...s, ...p } }, Object.keys(p).join(',')) }
  function setLook(p: Partial<Look>) {
    const look = { ...l, ...p }
    if (!look.surface && !look.boundary && !look.wire) {
      note(t('Keep one layer visible.', '请至少保留一个可见图层。'))
      return
    }
    change({ look }, Object.keys(p).join(','))
  }

  const load = (word: string, typing = false, reason: TransitionReason = 'braid-edit') => {
    if (reason !== 'none') pendingReasonRef.current = reason
    change({ raw: word, reduced: false, shape: typing ? s : { ...s, smooth: defaults.smooth, refine: defaults.refine } }, typing ? 'edit' : '')
    if (typing) setInteractedBraid(true)
    ride(still)
    select(-1)
    open(null)
  }

  function move(back: boolean) {
    const from = back ? prev : next
    if (!from.length) return
    const target = from.at(-1)!
    const prevB = b
    const nextB = inspect(target.raw).b
    const prevWord = prevB?.word ?? ''
    const nextWord = nextB?.word ?? ''
    const prevEntryId = prevB ? entryOf(prevB)?.id : undefined
    const nextEntryId = nextB ? entryOf(nextB)?.id : undefined
    const prevStrands = prevB?.n
    const nextStrands = nextB?.n
    let reason: TransitionReason = 'none'
    if (prevWord !== nextWord) {
      if (prevEntryId !== nextEntryId || prevStrands !== nextStrands || Boolean((prevB && entryOf(prevB)) || (nextB && entryOf(nextB)))) {
        reason = 'knot-switch'
      } else {
        reason = 'braid-edit'
      }
    } else if (reduced !== target.reduced) {
      reason = 'reduction-toggle'
    }
    pendingReasonRef.current = reason
    ;(back ? future : past)(v => [...v, doc])
    ;(back ? past : future)(from.slice(0, -1))
    last.current.key = ''
    write(target)
    ride(still)
    select(-1)
  }

  const action = (v: ViewAction) => { if (r.on) ride(still); ref.current?.action(v) }
  const goTab = (n: number) => { setTab(n); side.current?.scrollTo(0, 0) }

  // Synchronize HTML5 custom validity and accessible error announcement without jarring mid-typing spam.
  useEffect(() => {
    const el = braidInput.current
    if (!el) return
    el.setCustomValidity(error ?? '')
    const supportsNative = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('selector(:user-invalid)')
    if (!supportsNative) setUserInvalidFallback(Boolean(error && interactedBraid && blurredBraid))
    else setUserInvalidFallback(false)
  }, [error, interactedBraid, blurredBraid])

  useEffect(() => {
    if (!error) { setLiveError(''); return }
    const delay = blurredBraid ? 0 : 380
    const id = window.setTimeout(() => setLiveError(error), delay)
    return () => clearTimeout(id)
  }, [error, blurredBraid])

  // Clamp ride track when component count shrinks.
  useEffect(() => {
    if (g && r.track >= g.loops.length) {
      ride(v => ({ ...v, track: Math.max(0, g.loops.length - 1) }))
    }
  }, [g, r.track])

  useLayoutEffect(() => {
    let viewer: Viewer | null = null
    try {
      viewer = new Viewer(
        host.current!,
        (os, z, metrics) => {
          backend(os)
          setZoom(z)
          if (metrics) setRenderMetrics(metrics)
        },
        fail,
      )
      ref.current = viewer
      setViewerInstance(viewer)
    } catch (err) {
      fail(String(err))
      if (!readySentRef.current) {
        readySentRef.current = true
        desktopBridge.notifyAppReady()
      }
    }
    return () => {
      viewer?.dispose()
      ref.current = null
      setViewerInstance(null)
      committedSpecRef.current = null
    }
  }, [mounted])

  useLayoutEffect(() => {
    const viewer = ref.current
    if (!viewer) return
    const committed = committedSpecRef.current

    // 1. Initial mount
    if (committed === null) {
      if (job.result && b) {
        try {
          viewer.setModel(job.result.g, true, 'none')
          committedSpecRef.current = {
            word: b.word,
            reduced,
            layout: normalizeLayout(s.layout as string),
            shape: s,
            model: job.result.g,
            surface: job.result.g.surfaceInfo,
          }
          if (!readySentRef.current) {
            readySentRef.current = true
            desktopBridge.reportProgress(100, 'Ready')
            desktopBridge.notifyAppReady()
          }
        } catch (err) {
          fail(String(err))
          if (!readySentRef.current) {
            readySentRef.current = true
            desktopBridge.notifyAppReady()
          }
        }
        pendingReasonRef.current = 'none'
      }
      return
    }

    // 2. Invalid input or worker error
    if (!b || job.error) {
      viewer.cancelTransition()
      pendingReasonRef.current = 'none'
      return
    }

    // 3. Synchronous cache hit / rapid revert to committed mesh
    if (job.result && job.result.g === committed.model) {
      viewer.cancelTransition()
      pendingReasonRef.current = 'none'
      return
    }

    // 4. Valid new build ready
    if (job.result && job.result.g !== committed.model) {
      try {
        if (job.result.morph) {
          viewer.setMorph(job.result.morph, false)
        } else {
          const sameSpec = b.word === committed.word && reduced === committed.reduced
          const resolvedReason: TransitionReason = sameSpec
            ? 'none'
            : pendingReasonRef.current !== 'none'
              ? pendingReasonRef.current
              : b.word === committed.word
                ? 'reduction-toggle'
                : 'braid-edit'
          const prevSurf = committed.surface
          const nextSurf = job.result.g.surfaceInfo
          const localDiffEligible =
            resolvedReason === 'braid-edit' &&
            !reduced &&
            !committed.reduced &&
            Boolean(
              prevSurf &&
              nextSurf &&
              prevSurf.n === nextSurf.n &&
              prevSurf.bands.length === nextSurf.bands.length,
            )
          const fit = committed.word !== b.word && !localDiffEligible
          const diffMeta =
            resolvedReason === 'braid-edit' && (prevSurf || nextSurf || job.result.diff)
              ? { prevSurface: prevSurf, nextSurface: nextSurf, diff: job.result.diff }
              : undefined
          viewer.setModel(job.result.g, fit, resolvedReason, diffMeta)
        }
        committedSpecRef.current = {
          word: b.word,
          reduced,
          layout: normalizeLayout(s.layout as string),
          shape: s,
          model: job.result.g,
          surface: job.result.g.surfaceInfo,
        }
      } catch (err) { fail(String(err)) }
      pendingReasonRef.current = 'none'
      return
    }

    // 5. Pending worker build
    if (!job.result && (b.word !== committed.word || reduced !== committed.reduced)) {
      const reason: TransitionReason = pendingReasonRef.current !== 'none'
        ? pendingReasonRef.current
        : b.word === committed.word
          ? 'reduction-toggle'
          : 'braid-edit'
      viewer.beginTransition(reason)
    }
  }, [b, b?.word, reduced, s, job.result, job.error, mounted])

  const effectiveGround = resolvedTheme === 'dark' && l.ground === paper ? '#151c1a' : l.ground
  const effectiveLook = useMemo(
    () => (effectiveGround === l.ground ? l : { ...l, ground: effectiveGround }),
    [l, effectiveGround],
  )

  useLayoutEffect(() => { ref.current?.setLook(effectiveLook) }, [effectiveLook, mounted])
  useLayoutEffect(() => { ref.current?.select(band) }, [band, mounted])
  useLayoutEffect(() => { ref.current?.playback(previewReady ? r : still, previewReady && spin) }, [r, spin, previewReady, mounted])

  useEffect(() => {
    if (!g || !b) return
    try { localStorage.setItem(STORAGE, JSON.stringify(doc)); setStorage(true) } catch { setStorage(false) }
  }, [doc, g, b])

  useEffect(() => {
    document.documentElement.lang = cn ? 'zh-CN' : 'en'
    try { localStorage.setItem('isotopia.lang', cn ? 'zh' : 'en') } catch {}
  }, [cn])

  useEffect(() => {
    const h = () => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', h)
    return () => document.removeEventListener('fullscreenchange', h)
  }, [])

  useEffect(() => {
    if (!desktopBridge.isDesktop) return
    setIsDesktop(true)
    desktopBridge.reportProgress(85, 'Building initial Seifert surface')
    const unsub = desktopBridge.subscribeWindowState(setWindowState)
    desktopBridge.queryWindowState()
    return unsub
  }, [])

  useEffect(() => {
    if (runtimeError && !readySentRef.current) {
      readySentRef.current = true
      desktopBridge.notifyAppReady()
    }
  }, [runtimeError])

  useLayoutEffect(() => {
    updateMaxSidebarWidth()
  }, [updateMaxSidebarWidth, focus])

  useEffect(() => {
    const mainEl = mainRef.current
    if (!mainEl) return
    const onResize = () => updateMaxSidebarWidth()
    window.addEventListener('resize', onResize)
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(onResize)
      ro.observe(mainEl)
      if (panelRef.current) ro.observe(panelRef.current)
      return () => {
        ro.disconnect()
        window.removeEventListener('resize', onResize)
      }
    }
    return () => window.removeEventListener('resize', onResize)
  }, [updateMaxSidebarWidth])

  useEffect(() => () => {
    clearSnapTimer()
    dragCleanupRef.current?.()
    dragCleanupRef.current = null
  }, [clearSnapTimer])

  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const mq = matchMedia('(max-width: 850px)')
    const onChange = (e: MediaQueryListEvent) => {
      clearSnapTimer()
      dragSnapActiveRef.current = false
      setSidebarTransition('button')
      if (e.matches) {
        setSidebarOpen(false)
      } else {
        setSidebarOpen(readSidebarOpen(true))
      }
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [clearSnapTimer])

  useEffect(() => {
    const mode = readThemeMode()
    setThemeModeState(mode)
    setResolvedTheme(applyThemeMode(mode))
    return subscribeTheme((nextMode, nextResolved) => {
      setThemeModeState(nextMode)
      setResolvedTheme(nextResolved)
    })
  }, [])

  const cycleTheme = useCallback(() => {
    const nextMode = nextThemeMode(themeMode)
    const res = setThemeMode(nextMode)
    setThemeModeState(res.mode)
    setResolvedTheme(res.resolved)
  }, [themeMode])

  useEffect(() => {
    const m = matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => {
      setReducedMotion(m.matches)
      if (m.matches) { setSpin(false); ride(still) }
    }
    sync()
    m.addEventListener('change', sync)
    return () => { clearTimeout(noteTimer.current); m.removeEventListener('change', sync) }
  }, [])

  const fileName = 'isotopia-' + (entry?.id ?? (b?.word || 'unknot').slice(0, 45).replace(':', '-'))

  async function save(kind: ExportType, scale = 2, quality = .94, alpha = false) {
    if (busy || !g || !b || !ref.current || runtimeError) return
    working(true); msg('')
    try {
      if (kind === 'obj') download(await wavefront(g), fileName + '.obj')
      else if (kind === 'json') download(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }), fileName + '.json')
      else if (kind === 'moves') {
        const rec = bandsearchRecord(b, built, inv.result, entry)
        if (!rec) throw Error(t('No bandsearch record available.', '当前没有可导出的约化记录。'))
        download(new Blob([JSON.stringify(rec, null, 2)], { type: 'application/json' }), fileName + '-moves.json')
      } else {
        const blob = await ref.current.image(scale, kind === 'jpeg' ? 'jpeg' : 'png', quality, alpha)
        if (kind === 'copy') {
          if (!navigator.clipboard?.write || !window.ClipboardItem)
            throw Error(t('Clipboard unavailable. Save a PNG instead.', '剪贴板不可用，请另存为 PNG。'))
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
          note(t('Image copied', '已复制图像'))
        } else {
          download(blob, fileName + (kind === 'jpeg' ? '.jpg' : '.png'))
        }
      }
      open(null)
    } catch (e) {
      note(t('Export failed. ', '导出失败。') + String(e))
    } finally {
      working(false)
    }
  }

  async function importScene(f?: File) {
    if (!f) return
    try {
      if (f.size > 262144) throw Error('File exceeds 256 KiB.')
      const text = await f.text()
      if (/\.txt$/i.test(f.name)) { parse(text); load(text, false, 'knot-switch') }
      else { const v = readProject(text); pendingReasonRef.current = 'knot-switch'; change(v); ride(still); open(null) }
      action('reset'); goTab(0)
    } catch (e) {
      note(t('Could not open file. ', '文件读取失败。') + String(e))
    }
  }

  const startRide = (patch: Partial<Ride>) => { setSpin(false); ride(v => ({ ...v, ...patch })) }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (overlay || e.defaultPrevented || e.isComposing) return
      const text = e.target instanceof HTMLElement && e.target.matches('input,textarea,select,[contenteditable=true]')
      const cmd = e.ctrlKey || e.metaKey, k = e.key.toLowerCase()
      if (k === 'escape' && !document.fullscreenElement) {
        if (sidebarOpen && typeof matchMedia === 'function' && matchMedia('(max-width: 850px)').matches) {
          setSidebarOpen(false)
        } else if (r.on) {
          ride(still)
        } else {
          hide(!focus)
        }
        return
      }
      if (text) return
      if (cmd && k === 'c' && !window.getSelection()?.toString()) { e.preventDefault(); void save('copy') }
      if (cmd && k === 's' && previewReady) { e.preventDefault(); open('export') }
      if (cmd && k === 'o') { e.preventDefault(); file.current?.click() }
      if (cmd && (k === 'z' || k === 'y')) { e.preventDefault(); move(k === 'z' && !e.shiftKey) }
      if (k === 'f1' && previewReady) { e.preventDefault(); startRide({ on: !r.on, paused: false }) }
      if (k === '?') { e.preventDefault(); open('help') }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const flip = (i: number) => {
    if (!b || reduced || b.bands[i]?.j !== b.bands[i]?.i + 1) return
    load(code(b.bands.map((v, k) => k === i ? { ...v, twist: -v.twist } : v), b.n), true, 'braid-edit')
  }
  const toggleFull = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch { hide(!focus) }
  }

  const dark = parseInt(effectiveLook.ground.slice(1, 3), 16) * .3 + parseInt(effectiveLook.ground.slice(3, 5), 16) * .59 + parseInt(effectiveLook.ground.slice(5), 16) * .11 < 133
  const caption = title === knotId(entry?.id ?? '') && entry ? t('Knot ', '纽结 ') + title : t(title, translations[title] ?? title)
  const activeLabel = caption || (error ? t('Invalid braid', '无效辫词') : t('Braid editor', '辫词编辑器'))
  const renderedSidebarWidth = clampSidebarWidth(sidebarWidth, maxSidebarWidth)
  const toggleSidebar = () => {
    clearSnapTimer()
    dragSnapActiveRef.current = false
    setSidebarTransition('button')
    if (focus) {
      hide(false)
      setSidebarOpen(true)
      writeSidebarOpen(true)
      return
    }
    setSidebarOpen(v => {
      const nextOpen = !v
      if (typeof matchMedia !== 'function' || !matchMedia('(max-width: 850px)').matches) {
        writeSidebarOpen(nextOpen)
      }
      return nextOpen
    })
  }
  const closeSidebar = useCallback(() => {
    clearSnapTimer()
    dragSnapActiveRef.current = false
    setSidebarTransition('button')
    setSidebarOpen(false)
    if (typeof matchMedia !== 'function' || !matchMedia('(max-width: 850px)').matches) {
      writeSidebarOpen(false)
    }
  }, [clearSnapTimer])
  const finishSidebarDrag = useCallback((pointerId?: number) => {
    const session = dragSessionRef.current
    if (!session.active) return
    if (pointerId !== undefined && session.pointerId !== pointerId) return

    session.active = false
    dragCleanupRef.current?.()
    dragCleanupRef.current = null
    setSidebarDragging(false)

    const resizer = resizerRef.current
    if (resizer && session.pointerId >= 0) {
      try {
        if (resizer.hasPointerCapture?.(session.pointerId)) {
          resizer.releasePointerCapture(session.pointerId)
        }
      } catch {}
    }

    setSidebarTransition(getDragEndTransition(dragSnapActiveRef.current))
    writeSidebarOpen(session.open)
    writeSidebarWidth(session.width, maxSidebarWidthRef.current)
  }, [])
  const handleResizerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || focusRef.current) return
    if (typeof matchMedia === 'function' && matchMedia('(max-width: 850px)').matches) return
    const mainEl = mainRef.current
    if (!mainEl) return

    e.preventDefault()
    dragCleanupRef.current?.()
    dragCleanupRef.current = null

    if (dragSnapActiveRef.current) {
      clearSnapTimer()
      dragSnapActiveRef.current = false
    }

    const mainRect = mainEl.getBoundingClientRect()
    const relativeX = e.clientX - mainRect.left
    const currentOpen = sidebarOpenRef.current
    const currentWidth = sidebarWidthRef.current
    const currentRendered = clampSidebarWidth(currentWidth, maxSidebarWidthRef.current)
    const grabOffset = computeSidebarGrabOffset(currentOpen, relativeX, currentRendered)

    const session = {
      active: true,
      pointerId: e.pointerId,
      grabOffset,
      open: currentOpen,
      width: currentWidth,
    }
    dragSessionRef.current = session
    setSidebarDragging(true)
    setSidebarTransition('none')

    try {
      e.currentTarget.setPointerCapture?.(e.pointerId)
    } catch {}

    const onPointerMove = (ev: PointerEvent) => {
      const s = dragSessionRef.current
      if (!s.active || ev.pointerId !== s.pointerId) return
      const rect = mainRef.current?.getBoundingClientRect()
      if (!rect) return
      const panelW = focusRef.current ? 0 : (panelRef.current?.offsetWidth ?? 0)
      const liveMaxW = getEffectiveMaxWidth(rect.width, panelW)
      maxSidebarWidthRef.current = liveMaxW
      setMaxSidebarWidth(prev => (prev === liveMaxW ? prev : liveMaxW))

      const relX = ev.clientX - rect.left
      const step = stepSidebarDrag(
        { open: s.open, width: s.width, grabOffset: s.grabOffset },
        relX,
        { maxWidth: liveMaxW },
      )
      s.open = step.open
      s.width = step.width
      s.grabOffset = step.grabOffset

      sidebarOpenRef.current = step.open
      sidebarWidthRef.current = step.width
      setSidebarOpen(step.open)
      setSidebarWidth(step.width)

      const decision = getDragStepTransition(step.event, dragSnapActiveRef.current)
      dragSnapActiveRef.current = decision.dragSnapActive
      setSidebarTransition(decision.transitionMode)
      if (decision.startSnapTimer) {
        startDragSnapTimer()
      }
    }

    const onPointerUp = (ev: PointerEvent) => {
      finishSidebarDrag(ev.pointerId)
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    dragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }
  }
  const handleResizerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (focusRef.current) return
    if (typeof matchMedia === 'function' && matchMedia('(max-width: 850px)').matches) return
    const stepPx = e.shiftKey ? 48 : 16
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      clearSnapTimer()
      dragSnapActiveRef.current = false
      if (!sidebarOpenRef.current) return
      const nextW = clampSidebarWidth(renderedSidebarWidth - stepPx, maxSidebarWidthRef.current)
      setSidebarTransition('none')
      setSidebarWidth(nextW)
      writeSidebarWidth(nextW, maxSidebarWidthRef.current)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      clearSnapTimer()
      dragSnapActiveRef.current = false
      if (!sidebarOpenRef.current) {
        const nextW = clampSidebarWidth(sidebarWidthRef.current, maxSidebarWidthRef.current)
        setSidebarTransition('button')
        setSidebarOpen(true)
        setSidebarWidth(nextW)
        writeSidebarOpen(true)
        writeSidebarWidth(nextW, maxSidebarWidthRef.current)
      } else {
        const nextW = clampSidebarWidth(renderedSidebarWidth + stepPx, maxSidebarWidthRef.current)
        setSidebarTransition('none')
        setSidebarWidth(nextW)
        writeSidebarWidth(nextW, maxSidebarWidthRef.current)
      }
    } else if (e.key === 'Home') {
      e.preventDefault()
      clearSnapTimer()
      dragSnapActiveRef.current = false
      setSidebarTransition('button')
      setSidebarOpen(false)
      writeSidebarOpen(false)
    } else if (e.key === 'End') {
      e.preventDefault()
      clearSnapTimer()
      dragSnapActiveRef.current = false
      const nextW = clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, maxSidebarWidthRef.current)
      setSidebarTransition('button')
      setSidebarOpen(true)
      setSidebarWidth(nextW)
      writeSidebarOpen(true)
      writeSidebarWidth(nextW, maxSidebarWidthRef.current)
    }
  }
  const handleSidebarStorageError = useCallback(() => setStorage(false), [])
  const layers = ([['surface', t('Surface', '曲面'), Box], ['boundary', t('Boundary', '边界'), Waypoints], ['wire', t('Mesh', '网格'), Grid2x2]] as const).map(
    ([k, label, I]) => <button type="button" key={k} aria-pressed={l[k]} onClick={() => setLook({ [k]: !l[k] })}><I />{label}</button>,
  )

  const activeDiagramBands = reduced && built?.alt
    ? built.alt.bands.map(x => ({ i: x.i, j: x.j, twist: x.sign }))
    : b?.bands

  const meshBytes = g?.vertexBytes ?? (g
    ? g.positions.byteLength + g.normals.byteLength + g.faces.byteLength + g.owner.byteLength + g.ao.byteLength + g.field.byteLength +
      g.tube.vertices.byteLength + g.tube.normals.byteLength + g.tube.faces.byteLength + g.tube.group.byteLength + g.tube.ao.byteLength + g.tube.field.byteLength +
      g.loops.reduce((sum, loop) => sum + loop.byteLength, 0)
    : 0)
  const timings = g?.timings
  const cpuTotalMs = timings?.totalMs ?? g?.buildTime
  const invComputeMs = inv.result?.computeMs

  return (
    <div className={'app' + (isDesktop ? ' desktop' : '') + (focus ? ' focus' : '')}>
      <input ref={file} hidden type="file" accept=".json,.txt" onChange={e => { void importScene(e.target.files?.[0]); e.target.value = '' }} />
      <TitleBar
        t={t}
        cn={cn}
        isDesktop={isDesktop}
        windowState={windowState}
        sidebarOpen={sidebarOpen && !focus}
        onToggleSidebar={toggleSidebar}
        canUndo={prev.length > 0}
        canRedo={next.length > 0}
        onUndo={() => move(true)}
        onRedo={() => move(false)}
        storage={storage}
        themeMode={themeMode}
        resolvedTheme={resolvedTheme}
        onCycleTheme={cycleTheme}
        onToggleLang={() => language(!cn)}
        onOpenHelp={() => open('help')}
        onOpenProject={() => file.current?.click()}
        canExport={previewReady && Boolean(b) && !busy}
        onOpenExport={() => open('export')}
      />
      <main
        ref={mainRef}
        data-sidebar={sidebarOpen ? 'true' : 'false'}
        data-sidebar-transition={sidebarTransition}
        style={{ '--sidebar-w': `${renderedSidebarWidth}px` } as CSSProperties}
        onTransitionEnd={e => {
          if (e.target === mainRef.current && e.propertyName === 'grid-template-columns' && dragSnapActiveRef.current) {
            completeDragSnap()
          }
        }}
      >
        <div id="knot-sidebar" className="knot-sidebar-wrap" data-open={sidebarOpen && !focus}>
          <KnotSidebar
            open={sidebarOpen && !focus}
            onClose={closeSidebar}
            activeKey={activeKey}
            activeKnotInfoId={activeKnotInfoId}
            activeWord={b?.word ?? ''}
            activeLabel={activeLabel}
            lang={cn ? 'zh' : 'en'}
            onSelectKnot={item => {
              load(item.word, false, 'knot-switch')
              if (typeof matchMedia === 'function' && matchMedia('(max-width: 850px)').matches) {
                setSidebarOpen(false)
              }
            }}
            onStorageError={handleSidebarStorageError}
          />
        </div>
        {sidebarOpen && !focus && <div className="sidebar-backdrop" aria-hidden="true" onClick={closeSidebar} />}
        <section className="canvas-side">
          <div
            ref={resizerRef}
            role="separator"
            aria-orientation="vertical"
            aria-label={t('Resize library sidebar', '调整纽结导航栏宽度')}
            aria-controls="knot-sidebar"
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={maxSidebarWidth}
            aria-valuenow={sidebarOpen && !focus ? renderedSidebarWidth : 0}
            tabIndex={focus ? -1 : 0}
            className="sidebar-resizer"
            data-dragging={sidebarDragging ? 'true' : 'false'}
            onPointerDown={handleResizerPointerDown}
            onLostPointerCapture={() => finishSidebarDrag()}
            onKeyDown={handleResizerKeyDown}
          />
          <div className={'stage' + (dark ? ' dark' : '') + (l.grid ? ' dotted' : '')} style={{ backgroundColor: effectiveLook.ground }}>
            <div className="caption">
              <h1>
                {caption || (error ? t('Invalid braid', '无效辫词') : t('Braid editor', '辫词编辑器'))}
                {entry && caption !== title ? null : entry ? <span>{knotId(entry.id)}</span> : null}
              </h1>
              {b && (
                <div className="caption-meta">
                  {reduced
                    ? t('Band surface', '约化带曲面')
                    : currentLayout === 'Disk-band'
                      ? t('Disk-Band', '双圆盘 + 辫')
                      : t(s.layout, layoutNames[kinds.indexOf(currentLayout)] ?? s.layout)}
                  <span />
                  {r.on ? t('Ride', '漫游') : l.projection ? t('Perspective', '透视') : t('Orthographic', '正交')}
                </div>
              )}
            </div>
            <span id="viewport-hint" className="visually-hidden">
              {t('Drag to rotate, scroll to zoom, or use arrow keys, plus, minus, 0, and Home.', '拖动旋转，滚轮缩放，或使用方向键、加减号、0 与 Home 键操作。')}
            </span>
            <div
              ref={host}
              className={'viewport' + (!previewReady ? ' waiting' : '')}
              tabIndex={0}
              role="region"
              aria-roledescription={t('3D Seifert surface viewport', '三维 Seifert 曲面视口')}
              aria-describedby="viewport-hint"
              aria-label={(caption || t('Seifert surface', 'Seifert 曲面')) + ' · ' + (g ? t('Surface genus ', '曲面属 ') + g.genus : t('Preview', '预览'))}
            />
            <div className="view-modes">
              <Icon label={t('Fit', '适应窗口')} onClick={() => action('fit')}><Focus /></Icon>
              <Icon label={t('Reset view', '复位视角')} onClick={() => { setSpin(false); action('reset') }}><RotateCcw /></Icon>
              {typeof document !== 'undefined' && document.fullscreenEnabled && (
                <Icon label={full ? t('Exit fullscreen', '退出全屏') : t('Fullscreen', '全屏')} onClick={toggleFull}>
                  {full ? <Minimize2 /> : <Maximize2 />}
                </Icon>
              )}
              <Icon label={focus ? t('Show controls', '显示控制栏') : t('Hide controls', '收起控制栏')} onClick={() => hide(!focus)}>
                {focus ? <ChevronsLeft /> : <ChevronsRight />}
              </Icon>
            </div>
            {runtimeError ? (
              <div className="blocker" role="alert">
                {runtimeError}
                <div className="actions">
                  <button type="button" className="outline" onClick={() => { fail(''); job.retry(); remount(i => i + 1) }}>{t('Retry', '重试')}</button>
                  <button type="button" className="solid" onClick={() => { fail(''); change({ shape: defaults, reduced: false }); remount(i => i + 1) }}>{t('Reset shape', '复位造型')}</button>
                </div>
              </div>
            ) : !g && <div role="status" className="loading">{t('Building surface…', '构造曲面中…')}</div>}
            <div className="stage-bottom">
              <OrientationGizmo
                viewer={viewerInstance}
                lang={cn ? 'zh' : 'en'}
                className="orientation-gizmo"
                onInteract={() => { if (r.on) ride(still); setSpin(false) }}
              />
              <div className="layers">{layers}</div>
              <div className="zoom">
                <Icon label={t('Zoom out', '缩小')} disabled={r.on} onClick={() => action('out')}><Minus /></Icon>
                <button type="button" disabled={r.on} onClick={() => action('fit')}>{zoom}%</button>
                <Icon label={t('Zoom in', '放大')} disabled={r.on} onClick={() => action('in')}><Plus /></Icon>
              </div>
            </div>
            {r.on && (
              <div className="running">
                <Icon label={r.paused ? t('Resume', '继续') : t('Pause', '暂停')} onClick={() => startRide({ paused: !r.paused })}>
                  {r.paused ? <Orbit /> : <Pause />}
                </Icon>
                <Icon label={t('End ride', '退出漫游')} onClick={() => ride(still)}><X /></Icon>
              </div>
            )}
          </div>
          <footer className="foot">
            <dl className="metrics" aria-live="polite">
              {[
                [t('Strands', '股数'), b?.n],
                [b?.generators ? t('Crossings', '辫交叉') : t('Twists', '半扭数'), b?.twists],
                [t('Components', '边界分量'), b?.count],
                [t('Surface genus', '曲面属'), b ? g?.genus : undefined],
              ].map(([label, v]) => <div key={label}><dt>{label}</dt><dd>{v ?? '—'}</dd></div>)}
            </dl>
            <div className="tools">
              <Icon label={spin ? t('Pause rotation', '停止旋转') : t('Rotate', '自动旋转')} aria-pressed={spin} onClick={() => { ride(still); setSpin(!spin) }}>
                {spin ? <Pause /> : <Orbit />}
              </Icon>
              <button type="button" disabled={!b || s.smooth === 8} onClick={() => setShape({ smooth: s.smooth + 1 })}>
                {t('Smooth', '平滑')}{!!s.smooth && ' ' + s.smooth}
              </button>
              <button type="button" disabled={!b || s.refine === 3 || !!job.error} onClick={() => setShape({ refine: s.refine + 1 })}>
                {t('Refine', '细分')}{!!s.refine && ' ' + s.refine}
              </button>
              <Icon label={t('Reset shape', '复位造型')} onClick={() => { change({ shape: defaults, reduced: false }); action('reset') }}><Scan /></Icon>
            </div>
          </footer>
          {g && (
            <div className="telemetry" aria-label={t('Measured performance telemetry', '实测性能遥测')}>
              <span title={t('CPU pipeline stage timings', 'CPU 流水线阶段耗时')}>
                <strong>CPU</strong>{' '}
                {cpuTotalMs !== undefined ? cpuTotalMs.toFixed(1) : '—'} ms
                {timings && (
                  <small>
                    {' '}(p {timings.parseMs.toFixed(1)} · r {timings.reduceMs.toFixed(1)} · b {timings.buildMs.toFixed(1)} · s {timings.smoothMs.toFixed(1)} · f {timings.refineMs.toFixed(1)} · buf {timings.bufferMs.toFixed(1)})
                  </small>
                )}
              </span>
              {invComputeMs !== undefined && (
                <span><strong>{t('Inv', '不变量')}</strong> {invComputeMs.toFixed(2)} ms</span>
              )}
              {renderMetrics && (
                <>
                  <span>
                    <strong>{t('Frame', '帧耗时')}</strong> {renderMetrics.frameMs.toFixed(2)} ms · <strong>GPU</strong>{' '}
                    {renderMetrics.gpuMs !== null ? renderMetrics.gpuMs.toFixed(2) + ' ms' : 'N/A'}
                  </span>
                  <span>
                    {renderMetrics.fps > 0 ? renderMetrics.fps.toFixed(0) + ' fps · ' : ''}
                    {renderMetrics.drawCalls} {t('calls', '绘制')}
                  </span>
                  {renderMetrics.contextLostCount > 0 && (
                    <span className="telemetry-warn">
                      {t('Context lost', '上下文丢失')}: {renderMetrics.contextLostCount}
                    </span>
                  )}
                </>
              )}
              <span>
                <strong>{t('Mesh', '网格')}</strong> {(g.positions.length / 3).toLocaleString()}v · {(g.faces.length / 3).toLocaleString()}t · {g.loops.length}L · {formatBytes(meshBytes)}
              </span>
            </div>
          )}
        </section>
        <aside className="panel" ref={panelRef}>
          <Tabs tabs={tabs} selected={tab} set={goTab} label={t('Controls', '控制栏')} />
          <div className="panel-body" role="tabpanel" aria-labelledby={'tab' + tab} ref={side}>
            {tab === 0 && (
              <>
                <Group title={t('Braid word', '辫词')} side={<Icon label={t('Notation', '输入记法')} onClick={() => open('help')}><CircleHelp /></Icon>}>
                  <div className={'word' + (error ? ' invalid' : '')}>
                    <input
                      ref={braidInput}
                      aria-label={t('Braid word', '辫词')}
                      className={userInvalidFallback ? 'user-invalid-fallback' : undefined}
                      value={raw}
                      spellCheck={false}
                      autoCapitalize="off"
                      autoComplete="off"
                      autoCorrect="off"
                      onChange={e => load(e.target.value, true, 'braid-edit')}
                      onBlur={() => setBlurredBraid(true)}
                      aria-invalid={error ? 'true' : undefined}
                      aria-describedby={error ? 'braid-error' : undefined}
                      placeholder={t('Empty · unknot', '空辫 · 平凡结')}
                    />
                    <Icon label={t('Mirror', '镜像')} disabled={!b?.bands.length} onClick={() => b && load(code(b.bands.map(a => ({ ...a, twist: -a.twist })), b.n), false, 'braid-edit')}>
                      <UnfoldHorizontal />
                    </Icon>
                    <Icon label={t('Copy word', '复制辫词')} onClick={async () => {
                      try { await navigator.clipboard.writeText(raw); note(t('Copied', '已复制')) }
                      catch { note(t('Clipboard unavailable', '无法使用剪贴板')) }
                    }}>
                      <Copy />
                    </Icon>
                  </div>
                  {error && (
                    <div className="braid-error">
                      <span id="braid-error" className="braid-error-msg">{error}</span>
                      <div className="braid-error-actions">
                        <button type="button" className="text" onClick={() => load('AbAb', false, 'knot-switch')}>{t('Load figure eight', '载入八字结')}</button>
                        <button type="button" className="text" onClick={() => load('', false, 'knot-switch')}>{t('Clear', '清空')}</button>
                      </div>
                    </div>
                  )}
                  <div className="visually-hidden" aria-live="polite" aria-atomic="true">{liveError}</div>
                  {b && (
                    <Diagram
                      b={b}
                      bands={activeDiagramBands}
                      reduced={reduced && !!built?.alt}
                      t={t}
                      select={select}
                      flip={flip}
                    />
                  )}
                </Group>
                <Group title={t('Construction', '曲面构造')} side={<button type="button" className="text" onClick={() => goTab(3)}>{t('Details', '数学详情')} ↗</button>}>
                  <div className="seg">
                    <button type="button" aria-pressed={!reduced} onClick={() => { if (reduced) pendingReasonRef.current = 'reduction-toggle'; change({ reduced: false }) }}>{t('Original', '原始辫词')}</button>
                    <button type="button" aria-pressed={reduced} disabled={!b?.generators} onClick={() => { if (!reduced) pendingReasonRef.current = 'reduction-toggle'; change({ reduced: true }) }}>{t('Fewer bands', '约化扭带')}</button>
                  </div>
                  {entry && g && g.genus !== entry.genus && <p>{t('Table genus', '表列结属')} {entry.genus} · {t('Surface genus', '当前曲面属')} {g.genus}</p>}
                  {built?.alt && g && (
                    <p>
                      {b?.bands.length} → {built.alt.bands.length} {t('bands', '条带')} · <MathFormula tex={`g(\\Sigma) = ${g.genus}`} />
                    </p>
                  )}
                </Group>
                <details className="torus">
                  <summary>{t('Torus knot or link', '环面结与链环')} <MathFormula tex="T(p, q)" /></summary>
                  <Torus t={t} load={word => load(word, false, 'knot-switch')} />
                </details>
              </>
            )}
            {tab === 1 && <ShapePanel s={s} set={setShape} g={g} t={t} />}
            {tab === 2 && (
              <Display
                l={l}
                set={setLook}
                t={t}
                cpu={engine === 'CPU'}
                previewTransition={() => ref.current?.previewTransition()}
                canPreview={previewReady && l.transitions && !reducedMotion}
                reducedMotion={reducedMotion}
              />
            )}
            {tab === 3 && (b
              ? <MathPanel b={b} t={t} inv={inv.result} problem={inv.error} retry={inv.retry} reduced={reduced} change={() => { pendingReasonRef.current = 'reduction-toggle'; change({ reduced: !reduced }) }} built={built} fileName={fileName} />
              : <button type="button" className="outline" onClick={() => goTab(0)}>{t('Edit braid', '编辑辫词')}</button>)}
            {tab === 4 && <RidePanel t={t} r={r} set={startRide} g={g} />}
          </div>
          <div className="panel-foot">
            <span>{engine || '…'}</span>
            <span>{g ? (g.faces.length / 3).toLocaleString() + ' ' + t('triangles', '三角面') : '—'}</span>
            <button type="button" className="text" onClick={() => { change({ shape: defaults, look: initialLook, reduced: false }); setSpin(false); ride(still); action('reset') }}>
              <RotateCcw />{t('Reset', '重置')}
            </button>
          </div>
        </aside>
      </main>
      {alert && !overlay && <div role="status" className="toast">{alert}</div>}
      {overlay && (
        <Modal
          key={overlay}
          title={overlay === 'help' ? t('Using Isotopia', '使用 Isotopia') : t('Export', '导出')}
          close={() => open(null)}
          t={t}
        >
          {overlay === 'export' ? (
            <Output t={t} save={save} available={previewReady} busy={busy} hasMoves={Boolean(reduced && built?.alt)} />
          ) : (
            <div className="dialog-content help">
              <h3>{t('Notation', '记法')}</h3>
              <p>{t('A swaps lanes 1 and 2, B swaps 2 and 3; lowercase reverses the crossing. Click an adjacent letter below the diagram to flip it.', 'A 交换第 1、2 股，B 交换第 2、3 股，小写表示反向交叉。点击辫图下方的相邻字母可翻转交叉。')}</p>
              <dl>
                <div><dt>AbAb</dt><dd><MathFormula tex="1\ {-2}\ 1\ {-2}" /></dd></div>
                <div><dt><MathFormula tex="A^3" /></dt><dd><MathFormula tex="\sigma_1^3 = AAA" /></dd></div>
                <div><dt><MathFormula tex="A_3" /></dt><dd>{t('One band, three half twists', '同一条带半扭三次')}</dd></div>
                <div><dt><MathFormula tex="3:\!AA" /></dt><dd>{t('Three lanes, third idle', '显式三股，保留第 3 条空股')}</dd></div>
                <div><dt><MathFormula tex="T(p, q)" /></dt><dd>{t('Torus knot or link', '环面结或链环')}</dd></div>
                <div><dt><MathFormula tex="2g(\Sigma) = 2c - b - \chi" /></dt><dd>{t('Seifert surface genus', 'Seifert 曲面属公式')}</dd></div>
              </dl>
              <p>{t('Same parity per disk pair. Blank input gives one disk. Limits: 27 lanes, 4,096 half twists.', '每对盘之间半扭数须同奇偶；留空为单盘；上限 27 股、4,096 次半扭。')}</p>
              <h3>{t('View', '视图')}</h3>
              <p>{t('Drag to rotate, Shift/middle-drag to pan, scroll/right-drag to zoom.', '拖动旋转，Shift 或中键拖动平移，滚轮或右键拖动缩放。')}</p>
              <dl>
                <div><dt>← ↑ ↓ → · + −</dt><dd>{t('Rotate and zoom', '聚焦画布后旋转、缩放')}</dd></div>
                <div><dt>Esc · F1</dt><dd>{t('Toggle controls · ride', '收起控制栏 · 漫游')}</dd></div>
                <div><dt>Ctrl C · Ctrl S</dt><dd>{t('Copy image · export', '复制图像 · 导出')}</dd></div>
              </dl>
              <h3>{t('Data sources', '数据来源')}</h3>
              <p>
                {t(
                  'Knot table metadata, Dowker–Thistlethwaite (DT) notations, Alexander and Jones polynomials, signatures, bridge/braid indices, and geometric types are sourced from KnotInfo: Table of Knot Invariants (knotinfo.org, J. C. Cha & C. Livingston).',
                  '纽结表元数据、Dowker–Thistlethwaite (DT) 记号、Alexander 与 Jones 多项式、符号差、桥数/辫指数及几何分类均源自 KnotInfo: Table of Knot Invariants（knotinfo.org，J. C. Cha & C. Livingston）。',
                )}
              </p>
              <p>
                {t(
                  'The bundled offline dataset covers 0₁ and all 249 prime knots up to 10 crossings. The desktop app supports live sync (Sync) and opening the upstream page (Open) from the left library sidebar, while links and custom braids are analyzed locally.',
                  '内置离线数据集涵盖平凡结 0₁ 与全部 249 个 10 交叉以内素纽结；桌面端支持在左侧纽结库实时同步（同步）与打开上游页面（打开），多分量链环与自定义辫词则在本地完成分析。',
                )}
              </p>
              <small>Isotopia v{APP_VERSION} · 3D Knot &amp; Seifert Surface Topology Studio</small>
            </div>
          )}
          {alert && <p className="warning" role="alert">{alert}</p>}
        </Modal>
      )}
    </div>
  )
}
