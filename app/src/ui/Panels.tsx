import { useState } from 'react'
import { Check, Download, Copy, Pause, Play, RotateCcw, Square } from 'lucide-react'
import { layouts, defaults, type Shape } from '../mesh/model.ts'
import { palettes, type Look, type Ride } from '../view/style.ts'
import { computeTransitionSchedule, transitionProfileFor } from '../view/particles.ts'
import { Group, Icon, Slider, SpeedSlider, Toggle, type T } from './Controls.tsx'
import type { Geometry } from '../mesh/buffers.ts'

const layoutMeta: Record<typeof layouts[number], { zh: string; tagEn: string; tagZh: string }> = {
  Classic: { zh: '层叠盘', tagEn: 'Stacked', tagZh: '平行叠置' },
  Tapered: { zh: '渐缩盘', tagEn: 'Graded', tagZh: '梯度收窄' },
  Domes: { zh: '圆顶', tagEn: 'Convex', tagZh: '穹顶隆起' },
  'Circular braid': { zh: '环形辫', tagEn: 'Annular', tagZh: '环状编织' },
  Fan: { zh: '扇形', tagEn: 'Radial', tagZh: '扇面展开' },
  Petals: { zh: '花瓣', tagEn: 'Petal', tagZh: '花瓣簇' },
  Ribbon: { zh: '带状', tagEn: 'Shear', tagZh: '斜剪带' },
  Drum: { zh: '鼓形', tagEn: 'Helical', tagZh: '螺旋鼓' },
}

export function ShapePanel({ t, s, set, g }: { t: T; s: Shape; set: (p: Partial<Shape>) => void; g?: Geometry }) {
  const bytes = g?.vertexBytes ?? (g ? g.positions.byteLength + g.normals.byteLength + g.faces.byteLength + g.owner.byteLength + g.ao.byteLength + g.field.byteLength + g.tube.vertices.byteLength + g.tube.normals.byteLength + g.tube.faces.byteLength + g.tube.group.byteLength + g.tube.ao.byteLength + g.tube.field.byteLength + g.loops.reduce((sum, l) => sum + l.byteLength, 0) : 0)
  const totalMs = g?.timings?.totalMs ?? g?.buildTime ?? 0
  return (
    <>
      <Group title={t('Layout', '布局')} side={<button type="button" className="text" onClick={() => set(defaults)}>{t('Reset', '重置')}</button>}>
        <div className="layout-options">
          {layouts.map(layout => {
            const meta = layoutMeta[layout]
            const active = s.layout === layout
            return (
              <button type="button" key={layout} aria-pressed={active} onClick={() => set({ layout })}>
                <span className="layout-name">{t(layout, meta.zh)}</span>
                <span className="layout-tag">{t(meta.tagEn, meta.tagZh)}</span>
              </button>
            )
          })}
        </div>
      </Group>
      <Group title={t('Bands', '扭带')}>
        <Slider label={t('Width', '宽度')} min={.35} max={1.55} value={s.width} change={width => set({ width })} />
        <Slider label={t('Spacing', '盘间距')} min={.6} max={1.65} value={s.height} change={height => set({ height })} />
        <Slider label={t('Curvature', '弯曲')} min={.5} max={1.6} value={s.bow} change={bow => set({ bow })} />
        <Slider label={t('Taper', '收窄')} max={.8} value={s.taper} change={taper => set({ taper })} />
      </Group>
      <Group title={t('Mesh', '网格')}>
        <Slider label={t('Resolution', '分辨率')} min={1} max={4} step={1} value={s.resolution} change={resolution => set({ resolution })} />
        <Slider label={t('Smooth', '平滑')} max={8} step={1} value={s.smooth} change={smooth => set({ smooth })} />
        <Slider label={t('Repulsion', '排斥强度')} max={3} step={.25} value={s.repulsion} change={repulsion => set({ repulsion, smooth: s.smooth || 1 })} />
        <Slider label={t('Refine', '细分')} max={3} step={1} value={s.refine} change={refine => set({ refine })} />
        {g && (
          <p className="micro">
            {(g.positions.length / 3).toLocaleString()} {t('vertices', '顶点')} · {(g.faces.length / 3).toLocaleString()} {t('faces', '三角面')} · {(bytes / 1024).toFixed(0)} KiB · {totalMs.toFixed(1)} ms
          </p>
        )}
        {g && g.quality < s.resolution && <p>{t('Adaptive resolution', '自适应分辨率')} {g.quality}</p>}
      </Group>
    </>
  )
}

export function Display({ l, set, t, cpu, previewTransition, canPreview, reducedMotion }: {
  l: Look; set: (p: Partial<Look>) => void; t: T; cpu: boolean
  previewTransition: () => void; canPreview: boolean; reducedMotion: boolean
}) {
  const timing = { enabled: l.transitions, dissolveSpeed: l.dissolveSpeed, flightSpeed: l.flightSpeed, settleSpeed: l.settleSpeed }
  const knotProfile = transitionProfileFor('knot-switch', timing)
  const knotSchedule = computeTransitionSchedule(knotProfile, 1)
  const transitionsDefault = l.transitions && l.dissolveSpeed === 1 && l.flightSpeed === 1 && l.settleSpeed === 1
  return (
    <>
      <Group title={t('Material', '材质')}>
        <div className="palettes">
          {palettes.map(([name, front, back, edge], i) => (
            <button
              type="button"
              title={t(name, ['青瓷', '赤陶', '群青', '赭金', '白瓷'][i])}
              aria-label={name}
              aria-pressed={front === l.front && back === l.back && edge === l.edge}
              key={name}
              onClick={() => set({ front, back, edge })}
              style={{ background: 'linear-gradient(115deg,' + front + ' 48%,' + back + ' 48% 77%,' + edge + ' 77%)' }}
            >
              {l.front === front && l.back === back && l.edge === edge && <Check />}
            </button>
          ))}
        </div>
        <div className="paints">
          {(['front', 'back', 'edge', 'ground'] as const).map((k, i) => (
            <label key={k}>
              <input type="color" value={l[k]} onChange={e => set({ [k]: e.target.value })} />
              {t(['Front', 'Back', 'Link', 'Canvas'][i], ['正面', '背面', '边界', '背景'][i])}
            </label>
          ))}
        </div>
        <Slider label={t('Opacity', '不透明度')} min={.1} value={l.opacity} change={opacity => set({ opacity })} />
        <Slider label={t('Thickness', '边界粗细')} min={.25} max={2} value={l.thickness} change={thickness => set({ thickness })} />
        <Slider label={t('Lighting', '光源方向')} min={-180} max={180} step={1} value={l.light} suffix="°" change={light => set({ light })} />
        {!cpu && (
          <>
            <Slider label={t('Gloss', '光泽')} value={l.gloss} change={gloss => set({ gloss })} />
            <Toggle label={t('Faceted shading', '平面着色')} checked={l.flat} change={flat => set({ flat })} />
          </>
        )}
        <Toggle label={t('Two-sided color', '区分正反面')} checked={l.twoSided} change={twoSided => set({ twoSided })} />
        <Toggle label={t('Color by component', '分量着色')} checked={l.colors} change={colors => set({ colors })} />
      </Group>
      <Group
        title={t('Transitions', '过渡动画')}
        side={
          <div className="row transition-actions">
            <button type="button" className="text" disabled={!canPreview} onClick={previewTransition}>
              <Play />{t('Preview', '预览')}
            </button>
            <button
              type="button"
              className="text"
              disabled={transitionsDefault}
              onClick={() => set({ transitions: true, dissolveSpeed: 1, flightSpeed: 1, settleSpeed: 1 })}
            >
              {t('Reset', '重置')}
            </button>
          </div>
        }
      >
        <Toggle
          label={t('Particle transitions', '粒子过渡动画')}
          checked={l.transitions}
          disabled={reducedMotion}
          change={transitions => set({ transitions })}
        />
        <SpeedSlider
          label={t('Dissolve', '虚化速度')}
          value={l.dissolveSpeed}
          disabled={!l.transitions || reducedMotion}
          detail={`${knotProfile.meshFadeOutSeconds.toFixed(2)}s`}
          change={dissolveSpeed => set({ dissolveSpeed })}
        />
        <SpeedSlider
          label={t('Flight', '飞行速度')}
          value={l.flightSpeed}
          disabled={!l.transitions || reducedMotion}
          detail={`${knotProfile.flightSeconds.toFixed(2)}s`}
          change={flightSpeed => set({ flightSpeed })}
        />
        <SpeedSlider
          label={t('Solidify', '实化速度')}
          value={l.settleSpeed}
          disabled={!l.transitions || reducedMotion}
          detail={`${knotProfile.settleSeconds.toFixed(2)}s`}
          change={settleSpeed => set({ settleSpeed })}
        />
        <p className="micro">
          {reducedMotion
            ? t('Paused by system reduced-motion setting.', '已随系统“减弱动态效果”设置暂停。')
            : !l.transitions
              ? t('Instant switch · particle transitions off.', '即时切换 · 粒子过渡已关闭。')
              : `${t('Knot switch ≈ ', '切换纽结 ≈ ')}${knotSchedule.totalMorphToIdle.toFixed(2)}s · ${t('Dissolve ', '虚化 ')}${knotProfile.meshFadeOutSeconds.toFixed(2)}s · ${t('Flight ', '飞行 ')}${knotProfile.flightSeconds.toFixed(2)}s · ${t('Solidify ', '实化 ')}${knotProfile.settleSeconds.toFixed(2)}s`}
        </p>
      </Group>
      <Group title={t('View', '视图')}>
        <Toggle label={t('Grid', '背景点阵')} checked={l.grid} change={grid => set({ grid })} />
        <Toggle label={t('Perspective', '透视投影')} checked={l.projection} change={projection => set({ projection })} />
        {l.projection && <Slider label={t('Field of view', '视场角')} min={18} max={60} step={1} value={l.focal} suffix="°" change={focal => set({ focal })} />}
        {!cpu && (
          <>
            <label className="setting">
              {t('Contours', '等值线')}
              <select value={l.texture} onChange={e => set({ texture: Number(e.target.value) })}>
                {[t('None', '关闭'), t('Harmonic', '拓扑流线'), t('Horizontal', '水平等高'), t('Lattice', '空间斜格')].map((a, i) => <option key={i} value={i}>{a}</option>)}
              </select>
            </label>
            {l.texture > 0 && <Slider label={t('Frequency', '密度')} min={1} max={30} step={1} value={l.textureScale} change={textureScale => set({ textureScale })} />}
          </>
        )}
      </Group>
    </>
  )
}

export function RidePanel({ r, set, t, g }: { r: Ride; set: (v: Partial<Ride>) => void; t: T; g?: Geometry }) {
  const trackCount = g?.loops.length ?? 1
  const safeTrack = Math.min(r.track, Math.max(0, trackCount - 1))
  return (
    <Group title={t('Follow the boundary', '沿边界漫游')}>
      <div className="row ride-actions">
        <button type="button" className="solid" disabled={!g} onClick={() => r.on ? set({ paused: !r.paused }) : set({ on: true, paused: false })}>
          {r.on && !r.paused ? <Pause /> : <Play />}
          {r.on ? (r.paused ? t('Resume', '继续') : t('Pause', '暂停')) : t('Start ride', '开始漫游')}
        </button>
        <Icon label={t('Restart', '重新开始')} disabled={!g} onClick={() => set({ restart: r.restart + 1, on: true, paused: false })}><RotateCcw /></Icon>
        <Icon label={t('Stop', '停止')} disabled={!r.on} onClick={() => set({ on: false })}><Square /></Icon>
      </div>
      <label className="setting">
        {t('Component', '分量')}
        <select value={safeTrack} onChange={e => set({ track: Number(e.target.value) })}>
          {g?.loops.map((_, i) => <option key={i} value={i}>{i + 1}</option>)}
        </select>
      </label>
      <Slider label={t('Speed', '速度')} min={.1} max={3} step={.1} value={r.speed} suffix="×" change={speed => set({ speed })} />
      <Slider label={t('Distance', '镜头距离')} min={.5} max={3} step={.1} value={r.offset} change={offset => set({ offset })} />
      <Slider label={t('Roll', '镜头滚转')} min={-180} max={180} step={1} value={r.roll} suffix="°" change={roll => set({ roll })} />
    </Group>
  )
}

export type ExportType = 'png' | 'jpeg' | 'obj' | 'json' | 'moves' | 'copy'

export function Output({ t, save, available, busy, hasMoves }: {
  t: T; save: (kind: ExportType, scale: number, quality: number, alpha: boolean) => void; available: boolean; busy: boolean; hasMoves: boolean
}) {
  const [scale, S] = useState(2)
  const [format, F] = useState<ExportType>('png')
  const [quality, Q] = useState(.94)
  const [alpha, A] = useState(false)
  const image = format === 'png' || format === 'jpeg'
  return (
    <div className="dialog-content">
      <label className="setting">
        {t('Format', '格式')}
        <select data-first value={format} onChange={e => F(e.target.value as ExportType)}>
          <option value="png">PNG</option>
          <option value="jpeg">JPEG</option>
          <option value="obj">{t('Surface + boundaries', '曲面与边界')} · OBJ</option>
          <option value="json">{t('Project', '工程')} · JSON</option>
          <option value="moves" disabled={!hasMoves}>{t('Bandsearch moves', '约化变换记录')} · JSON</option>
        </select>
      </label>
      {image && (
        <>
          <Slider label={t('Scale', '倍率')} value={scale} change={S} min={1} max={4} step={1} suffix="×" />
          {format === 'jpeg'
            ? <Slider label={t('Quality', '质量')} value={quality} change={Q} min={.3} step={.01} />
            : <Toggle label={t('Transparent background', '透明背景')} checked={alpha} change={A} />}
          <p>{t('Limit: 4,096 px per side, 12 MP.', '上限：单边 4,096 像素，总计 1,200 万像素。')}</p>
        </>
      )}
      {format === 'obj' && <p>{t('Oriented triangles and closed boundary loops.', '导出定向三角面与闭合边界折线。')}</p>}
      {format === 'moves' && (
        <p>
          {hasMoves
            ? t('BandsearchRecord v1 JSON: initial/reduced bands, topology before/after, invariants, and BKL/flype steps.', 'BandsearchRecord v1 JSON：含约化前后带词、曲面拓扑、不变量与 BKL/flype 步骤。')
            : t('Enable "Fewer bands" to generate a bandsearch record.', '请先开启“约化扭带”以生成变换记录。')}
        </p>
      )}
      <div className="actions">
        {image && (
          <button type="button" className="outline" onClick={() => save('copy', scale, quality, format === 'png' && alpha)} disabled={busy || !available}>
            <Copy />{t('Copy PNG', '复制 PNG')}
          </button>
        )}
        <button type="button" className="solid" disabled={!available || busy || (format === 'moves' && !hasMoves)} onClick={() => save(format, scale, quality, alpha)}>
          <Download />{busy ? t('Preparing…', '生成中…') : t('Save', '保存')}
        </button>
      </div>
    </div>
  )
}
