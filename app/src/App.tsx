import { useRef, useState, useEffect, useMemo, useLayoutEffect } from 'react'
import {
  ArrowDownToLine, BookOpen, Box, ChevronsLeft, ChevronsRight, CircleHelp, Copy,
  FolderOpen, Focus, Grid2x2, Languages, Maximize2, Minimize2, Minus, Orbit,
  Pause, Plus, Redo2, RotateCcw, Scan, Undo2, UnfoldHorizontal, Waypoints, X,
} from 'lucide-react'
import { parse, BraidError, code, type Braid } from './math/braid.ts'
import type { Invariants } from './math/invariants.ts'
import { Viewer } from './view/engine.ts'
import type { TransitionReason } from './view/particles.ts'
import type { Geometry } from './mesh/buffers.ts'
import { defaults, type Shape } from './mesh/model.ts'
import { initialLook, still, type Ride, type Look, type RenderMetrics, type ViewAction } from './view/style.ts'
import { useJob, type Built } from './ui/jobs.ts'
import { bandsearchRecord, entryOf, example, readProject, type Project, nameOf, knotId, presets, download, wavefront } from './ui/data.ts'
import { Diagram, Group, Icon, Library, Modal, Tabs, Torus, type T } from './ui/Controls.tsx'
import { MathPanel } from './ui/MathPanel.tsx'
import { Display, ShapePanel, Output, RidePanel, type ExportType } from './ui/Panels.tsx'

type Overlay = 'help' | 'library' | 'export' | null
const STORAGE = 'isotopia.project.v1'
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
const labels = presets.map(p => nameOf(parse(p.word)))
const layoutNames = ['层叠盘', '渐缩盘', '圆顶', '环形辫', '扇形', '花瓣', '带状', '鼓形']
const kinds = ['Classic', 'Tapered', 'Domes', 'Circular braid', 'Fan', 'Petals', 'Ribbon', 'Drum']

function logo() {
  return (
    <svg viewBox="0 0 44 44" className="logo" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" aria-hidden="true">
      {[0, 120, 240].map(angle => (
        <path key={angle} transform={'rotate(' + angle + ' 22 22)'} d="M12 24C7 13 13 3 22 3S37 14 32 24Q30 28 25 31" />
      ))}
    </svg>
  )
}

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

  const file = useRef<HTMLInputElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const ref = useRef<Viewer | null>(null)
  const side = useRef<HTMLDivElement>(null)
  const braidInput = useRef<HTMLInputElement>(null)
  const [full, setFull] = useState(false)
  const committedSpecRef = useRef<{ word: string; reduced: boolean; model: Geometry } | null>(null)
  const pendingReasonRef = useRef<TransitionReason>('none')
  const noteTimer = useRef(0)

  const { b, error } = useMemo(() => inspect(raw), [raw])
  const entry = b && entryOf(b)
  const title = b ? nameOf(b) : ''
  const inv = useJob<Invariants>('math', b?.generators ? b.word : null)
  const job = useJob<Built>('shape', b?.word ?? null, s, reduced, entry?.genus)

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
    try {
      ref.current = new Viewer(
        host.current!,
        (os, z, metrics) => {
          backend(os)
          setZoom(z)
          if (metrics) setRenderMetrics(metrics)
        },
        fail,
      )
    } catch (err) { fail(String(err)) }
    return () => { ref.current?.dispose(); ref.current = null; committedSpecRef.current = null }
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
          committedSpecRef.current = { word: b.word, reduced, model: job.result.g }
        } catch (err) { fail(String(err)) }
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
      const sameSpec = b.word === committed.word && reduced === committed.reduced
      const resolvedReason: TransitionReason = sameSpec
        ? 'none'
        : pendingReasonRef.current !== 'none'
          ? pendingReasonRef.current
          : b.word === committed.word
            ? 'reduction-toggle'
            : 'braid-edit'
      const fit = committed.word !== b.word
      try {
        viewer.setModel(job.result.g, fit, resolvedReason)
        committedSpecRef.current = { word: b.word, reduced, model: job.result.g }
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
  }, [b, b?.word, reduced, job.result, job.error, mounted])

  useLayoutEffect(() => { ref.current?.setLook(l) }, [l, mounted])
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
      if (k === 'escape' && !document.fullscreenElement) { if (r.on) ride(still); else hide(!focus); return }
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
  const browse = () => open('library')
  const toggleFull = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch { hide(!focus) }
  }

  const dark = parseInt(l.ground.slice(1, 3), 16) * .3 + parseInt(l.ground.slice(3, 5), 16) * .59 + parseInt(l.ground.slice(5), 16) * .11 < 133
  const caption = title === knotId(entry?.id ?? '') && entry ? t('Knot ', '纽结 ') + title : t(title, translations[title] ?? title)
  const historyControls = (
    <>
      <Icon disabled={!prev.length} label={t('Undo', '撤销')} onClick={() => move(true)}><Undo2 /></Icon>
      <Icon disabled={!next.length} label={t('Redo', '重做')} onClick={() => move(false)}><Redo2 /></Icon>
    </>
  )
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
    <div className={'app' + (focus ? ' focus' : '')}>
      <header className="top">
        <div className="brand">{logo()}Isotopia</div>
        <div className="undo">{historyControls}</div>
        <div className="top-end">
          {!storage && <span role="status">{t('Autosave off', '未自动保存')}</span>}
          <Icon label={cn ? 'English' : '简体中文'} onClick={() => language(!cn)}><Languages /></Icon>
          <Icon label={t('Help', '帮助')} onClick={() => open('help')}><CircleHelp /></Icon>
          <Icon label={t('Open project', '打开工程')} onClick={() => file.current?.click()}><FolderOpen /></Icon>
          <input ref={file} hidden type="file" accept=".json,.txt" onChange={e => { void importScene(e.target.files?.[0]); e.target.value = '' }} />
          <button type="button" className="solid" disabled={!previewReady || !b || busy} onClick={() => open('export')}>
            <ArrowDownToLine /><span>{t('Export', '导出')}</span>
          </button>
        </div>
      </header>
      <main>
        <section className="canvas-side">
          <div className={'stage' + (dark ? ' dark' : '') + (l.grid ? ' dotted' : '')} style={{ backgroundColor: l.ground }}>
            <div className="caption">
              <h1>
                {caption || (error ? t('Invalid braid', '无效辫词') : t('Braid editor', '辫词编辑器'))}
                {entry && caption !== title ? null : entry ? <span>{knotId(entry.id)}</span> : null}
              </h1>
              {b && (
                <div className="caption-meta">
                  {reduced ? t('Band surface', '约化带曲面') : t(s.layout, layoutNames[kinds.indexOf(s.layout)])}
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
              {document.fullscreenEnabled && (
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
              <div className="axes">
                {(['front', 'right', 'top'] as const).map((v, i) => (
                  <button type="button" key={v} title={t(['Front', 'Right', 'Top'][i], ['正视图', '右视图', '俯视图'][i])} onClick={() => action(v)}>
                    {['Y', 'X', 'Z'][i]}
                  </button>
                ))}
              </div>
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
        <aside className="panel">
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
                <Group title={t('Examples', '常用结与链环')} side={<button type="button" className="text" onClick={browse}><BookOpen />{t('Table', '结表')} · 249</button>}>
                  <div className="examples">
                    {presets.map((p, i) => (
                      <button
                        type="button"
                        key={p.label}
                        aria-pressed={p.word === b?.word}
                        onClick={() => load(p.word, false, 'knot-switch')}
                        title={p.word || t('Unknot', '平凡结')}
                      >
                        {t(knotId(p.label), translations[labels[i]] ?? knotId(p.label))}
                      </button>
                    ))}
                  </div>
                </Group>
                <Group title={t('Construction', '曲面构造')} side={<button type="button" className="text" onClick={() => goTab(3)}>{t('Details', '数学详情')} ↗</button>}>
                  <div className="seg">
                    <button type="button" aria-pressed={!reduced} onClick={() => { if (reduced) pendingReasonRef.current = 'reduction-toggle'; change({ reduced: false }) }}>{t('Original', '原始辫词')}</button>
                    <button type="button" aria-pressed={reduced} disabled={!b?.generators} onClick={() => { if (!reduced) pendingReasonRef.current = 'reduction-toggle'; change({ reduced: true }) }}>{t('Fewer bands', '约化扭带')}</button>
                  </div>
                  {entry && g && g.genus !== entry.genus && <p>{t('Table genus', '表列结属')} {entry.genus} · {t('Surface genus', '当前曲面属')} {g.genus}</p>}
                  {built?.alt && g && <p>{b?.bands.length} → {built.alt.bands.length} {t('bands', '条带')} · g(Σ) = {g.genus}</p>}
                </Group>
                <details className="torus">
                  <summary>{t('Torus knot or link', '环面结与链环')} T(p, q)</summary>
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
          title={overlay === 'library' ? t('Knot table', '纽结表') : overlay === 'help' ? t('Using Isotopia', '使用 Isotopia') : t('Export', '导出')}
          close={() => open(null)}
          t={t}
          wide={overlay === 'library'}
        >
          {overlay === 'library' ? (
            <Library load={word => load(word, false, 'knot-switch')} t={t} active={b?.word ?? ''} />
          ) : overlay === 'export' ? (
            <Output t={t} save={save} available={previewReady} busy={busy} hasMoves={Boolean(reduced && built?.alt)} />
          ) : (
            <div className="dialog-content help">
              <h3>{t('Notation', '记法')}</h3>
              <p>{t('A swaps lanes 1 and 2, B swaps 2 and 3; lowercase reverses the crossing. Click an adjacent letter below the diagram to flip it.', 'A 交换第 1、2 股，B 交换第 2、3 股，小写表示反向交叉。点击辫图下方的相邻字母可翻转交叉。')}</p>
              <dl>
                <div><dt>AbAb</dt><dd>1 −2 1 −2</dd></div>
                <div><dt>A^3</dt><dd>AAA</dd></div>
                <div><dt>A3</dt><dd>{t('One band, three half twists', '同一条带半扭三次')}</dd></div>
                <div><dt>3:AA</dt><dd>{t('Three lanes, third idle', '显式三股，保留第 3 条空股')}</dd></div>
              </dl>
              <p>{t('Same parity per disk pair. Blank input gives one disk. Limits: 27 lanes, 4,096 half twists.', '每对盘之间半扭数须同奇偶；留空为单盘；上限 27 股、4,096 次半扭。')}</p>
              <h3>{t('View', '视图')}</h3>
              <p>{t('Drag to rotate, Shift/middle-drag to pan, scroll/right-drag to zoom.', '拖动旋转，Shift 或中键拖动平移，滚轮或右键拖动缩放。')}</p>
              <dl>
                <div><dt>← ↑ ↓ → · + −</dt><dd>{t('Rotate and zoom', '聚焦画布后旋转、缩放')}</dd></div>
                <div><dt>Esc · F1</dt><dd>{t('Toggle controls · ride', '收起控制栏 · 漫游')}</dd></div>
                <div><dt>Ctrl C · Ctrl S</dt><dd>{t('Copy image · export', '复制图像 · 导出')}</dd></div>
              </dl>
              <small>Isotopia · 3D Knot &amp; Seifert Surface Topology Studio</small>
            </div>
          )}
          {alert && <p className="warning" role="alert">{alert}</p>}
        </Modal>
      )}
    </div>
  )
}
