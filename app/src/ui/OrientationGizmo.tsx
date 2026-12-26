import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react'
import type { AxisKey, CameraQuaternion, Viewer } from '../view/engine.ts'

export type { AxisKey, CameraQuaternion }
export type AxisCode = '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z'

export const GIZMO_VIEWBOX_SIZE = 96
export const GIZMO_CENTER = 48
export const GIZMO_RADIUS = 31
const GIZMO_HUB_RADIUS = 2.5

export type ProjectedAxisNode = {
  axis: AxisKey
  code: AxisCode
  family: 'X' | 'Y' | 'Z'
  positive: boolean
  label: string
  vx: number
  vy: number
  vz: number
  x: number
  y: number
  r: number
  color: string
  shadeColor: string
  strokeColor: string
}

export type OrientationGizmoProps = {
  viewer: Viewer | null
  lang?: 'en' | 'zh'
  className?: string
  onInteract?: () => void
}

type AxisSpec = {
  axis: AxisKey
  code: AxisCode
  family: 'X' | 'Y' | 'Z'
  positive: boolean
  label: string
  dir: readonly [number, number, number]
  color: string
  shadeColor: string
  strokeColor: string
}

const AXIS_SPECS: readonly AxisSpec[] = [
  {
    axis: 'posX',
    code: '+X',
    family: 'X',
    positive: true,
    label: 'X',
    dir: [1, 0, 0],
    color: '#b83733',
    shadeColor: '#a32d29',
    strokeColor: '#eb8885',
  },
  {
    axis: 'negX',
    code: '-X',
    family: 'X',
    positive: false,
    label: '-X',
    dir: [-1, 0, 0],
    color: '#b83733',
    shadeColor: '#a32d29',
    strokeColor: '#eb8885',
  },
  {
    axis: 'posY',
    code: '+Y',
    family: 'Y',
    positive: true,
    label: 'Y',
    dir: [0, 1, 0],
    color: '#1b7746',
    shadeColor: '#156339',
    strokeColor: '#6fd199',
  },
  {
    axis: 'negY',
    code: '-Y',
    family: 'Y',
    positive: false,
    label: '-Y',
    dir: [0, -1, 0],
    color: '#1b7746',
    shadeColor: '#156339',
    strokeColor: '#6fd199',
  },
  {
    axis: 'posZ',
    code: '+Z',
    family: 'Z',
    positive: true,
    label: 'Z',
    dir: [0, 0, 1],
    color: '#2c6ec4',
    shadeColor: '#1d5199',
    strokeColor: '#7bb2f2',
  },
  {
    axis: 'negZ',
    code: '-Z',
    family: 'Z',
    positive: false,
    label: '-Z',
    dir: [0, 0, -1],
    color: '#2c6ec4',
    shadeColor: '#1d5199',
    strokeColor: '#7bb2f2',
  },
]

const AXIS_CODE_TO_KEY: Record<AxisCode, AxisKey> = {
  '+X': 'posX',
  '-X': 'negX',
  '+Y': 'posY',
  '-Y': 'negY',
  '+Z': 'posZ',
  '-Z': 'negZ',
}

function normalizeVec3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z)
  if (len <= 1e-12) return [0, 0, 1]
  return [x / len, y / len, z / len]
}

export function lookAtQuaternion(
  eye: readonly [number, number, number],
  up: readonly [number, number, number],
): CameraQuaternion {
  const [zx, zy, zz] = normalizeVec3(eye[0], eye[1], eye[2])
  // x = normalize(up x z)
  let xx = up[1] * zz - up[2] * zy
  let xy = up[2] * zx - up[0] * zz
  let xz = up[0] * zy - up[1] * zx
  if (Math.hypot(xx, xy, xz) <= 1e-12) {
    xx = 1
    xy = 0
    xz = 0
  } else {
    ;[xx, xy, xz] = normalizeVec3(xx, xy, xz)
  }
  // y = z x x
  const yx = zy * xz - zz * xy
  const yy = zz * xx - zx * xz
  const yz = zx * xy - zy * xx

  // Rotation matrix columns are x, y, z -> row-major m_ij:
  // [ xx yx zx ]
  // [ xy yy zy ]
  // [ xz yz zz ]
  const trace = xx + yy + zz
  let qx: number, qy: number, qz: number, qw: number
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1)
    qw = 0.25 / s
    qx = (yz - zy) * s
    qy = (zx - xz) * s
    qz = (xy - yx) * s
  } else if (xx > yy && xx > zz) {
    const s = 2 * Math.sqrt(1 + xx - yy - zz)
    qw = (yz - zy) / s
    qx = 0.25 * s
    qy = (yx + xy) / s
    qz = (zx + xz) / s
  } else if (yy > zz) {
    const s = 2 * Math.sqrt(1 + yy - xx - zz)
    qw = (zx - xz) / s
    qx = (yx + xy) / s
    qy = 0.25 * s
    qz = (zy + yz) / s
  } else {
    const s = 2 * Math.sqrt(1 + zz - xx - yy)
    qw = (xy - yx) / s
    qx = (zx + xz) / s
    qy = (zy + yz) / s
    qz = 0.25 * s
  }
  const norm = Math.hypot(qx, qy, qz, qw) || 1
  return [qx / norm, qy / norm, qz / norm, qw / norm]
}

export const HOME_CAMERA_QUATERNION: CameraQuaternion = lookAtQuaternion([4, -7, 3.6], [0, 0, 1])

export function axisTargetQuaternion(axis: AxisKey): CameraQuaternion {
  switch (axis) {
    case 'posX':
      return lookAtQuaternion([1, 0, 0], [0, 0, 1])
    case 'negX':
      return lookAtQuaternion([-1, 0, 0], [0, 0, 1])
    case 'posY':
      return lookAtQuaternion([0, 1, 0], [0, 0, 1])
    case 'negY':
      return lookAtQuaternion([0, -1, 0], [0, 0, 1])
    case 'posZ':
      return lookAtQuaternion([0, 0, 1], [0, 1, 0])
    case 'negZ':
      return lookAtQuaternion([0, 0, -1], [0, 1, 0])
  }
}

function normalizeQuaternion(q: readonly [number, number, number, number]): CameraQuaternion {
  const [x, y, z, w] = q
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
    return [0, 0, 0, 1]
  }
  const len = Math.hypot(x, y, z, w)
  if (len <= 1e-12) return [0, 0, 0, 1]
  return [x / len, y / len, z / len, w / len]
}

/**
 * Projects the 6 world coordinate axes (+/-X, +/-Y, +/-Z) into camera view space
 * by applying the inverse camera rotation quaternion, returning them sorted
 * back-to-front by view-space depth `vz`.
 */
export function projectGizmoAxes(
  q: CameraQuaternion,
  radius = GIZMO_RADIUS,
  center = GIZMO_CENTER,
): ProjectedAxisNode[] {
  const [qx, qy, qz, qw] = normalizeQuaternion(q)
  // Inverse unit quaternion = conjugate [-qx, -qy, -qz, qw]
  const rx = -qx
  const ry = -qy
  const rz = -qz
  const rw = qw

  const nodes: ProjectedAxisNode[] = AXIS_SPECS.map(spec => {
    const [px, py, pz] = spec.dir
    const ix = rw * px + ry * pz - rz * py
    const iy = rw * py + rz * px - rx * pz
    const iz = rw * pz + rx * py - ry * px
    const iw = -rx * px - ry * py - rz * pz

    const vx = ix * rw + iw * -rx + iy * -rz - iz * -ry
    const vy = iy * rw + iw * -ry + iz * -rx - ix * -rz
    const vz = iz * rw + iw * -rz + ix * -ry - iy * -rx

    const x = center + vx * radius
    const y = center - vy * radius
    const r = spec.positive ? 8.8 + vz * 1.1 : 6.6 + vz * 0.9

    return {
      axis: spec.axis,
      code: spec.code,
      family: spec.family,
      positive: spec.positive,
      label: spec.label,
      vx,
      vy,
      vz,
      x,
      y,
      r,
      color: spec.color,
      shadeColor: spec.shadeColor,
      strokeColor: spec.strokeColor,
    }
  })

  nodes.sort((a, b) => {
    const dz = a.vz - b.vz
    if (Math.abs(dz) > 1e-6) return dz
    return (a.positive ? 1 : 0) - (b.positive ? 1 : 0)
  })
  return nodes
}

/**
 * Selects the frontmost projected axis node (highest `vz`) within hit radius
 * around `(svgX, svgY)` in `0..96` SVG coordinates.
 */
export function hitTestGizmoAxes(
  nodes: readonly ProjectedAxisNode[],
  svgX: number,
  svgY: number,
  hitRadius = 11.5,
): ProjectedAxisNode | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]
    const rHit = Math.max(hitRadius, node.r + 2.5)
    const dx = svgX - node.x
    const dy = svgY - node.y
    if (dx * dx + dy * dy <= rHit * rHit) return node
  }
  return null
}

function axisHintLabel(axis: AxisKey, lang: 'en' | 'zh'): string {
  switch (axis) {
    case 'posX':
      return lang === 'zh' ? '+X · 右视图' : '+X · Right'
    case 'negX':
      return lang === 'zh' ? '-X · 左视图' : '-X · Left'
    case 'posY':
      return lang === 'zh' ? '+Y · 后视图' : '+Y · Back'
    case 'negY':
      return lang === 'zh' ? '-Y · 正视图' : '-Y · Front'
    case 'posZ':
      return lang === 'zh' ? '+Z · 俯视图' : '+Z · Top'
    case 'negZ':
      return lang === 'zh' ? '-Z · 仰视图' : '-Z · Bottom'
  }
}

function axisAriaLabel(axis: AxisKey, lang: 'en' | 'zh'): string {
  return lang === 'zh'
    ? `对齐到 ${axisHintLabel(axis, 'zh')}`
    : `Align view to ${axisHintLabel(axis, 'en')}`
}

type DragState = {
  pointerId: number
  startX: number
  startY: number
  lastX: number
  lastY: number
  moved: boolean
  downAxis: AxisKey | null
}

export function OrientationGizmo({ viewer, lang = 'en', className, onInteract }: OrientationGizmoProps) {
  const uid = useId().replace(/:/g, '')
  const [quat, setQuat] = useState<CameraQuaternion>(() =>
    viewer ? viewer.getCameraQuaternion() : HOME_CAMERA_QUATERNION,
  )
  const [hoverAxis, setHoverAxis] = useState<AxisCode | null>(null)
  const [focusAxis, setFocusAxis] = useState<AxisCode | null>(null)
  const [dragging, setDragging] = useState(false)

  const containerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const suppressClickRef = useRef(false)
  const pointerRecentRef = useRef(false)

  useEffect(() => {
    if (!viewer) return
    setQuat(viewer.getCameraQuaternion())
    return viewer.onCameraChange(q => {
      setQuat(q)
    })
  }, [viewer])

  const nodes = useMemo(() => projectGizmoAxes(quat, GIZMO_RADIUS, GIZMO_CENTER), [quat])

  const clientToSvg = (clientX: number, clientY: number) => {
    const el = svgRef.current ?? containerRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return {
      svgX: ((clientX - rect.left) / rect.width) * GIZMO_VIEWBOX_SIZE,
      svgY: ((clientY - rect.top) / rect.height) * GIZMO_VIEWBOX_SIZE,
      refSize: rect.width,
    }
  }

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    pointerRecentRef.current = true
    setTimeout(() => {
      pointerRecentRef.current = false
    }, 0)
    const pt = clientToSvg(e.clientX, e.clientY)
    const hit = pt ? hitTestGizmoAxes(nodes, pt.svgX, pt.svgY) : null
    if (hit) setHoverAxis(hit.code)
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
      downAxis: hit ? hit.axis : null,
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {}
  }

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (drag && drag.pointerId === e.pointerId) {
      const travel = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY)
      if (!drag.moved && travel > 3) {
        drag.moved = true
        setDragging(true)
      }
      if (drag.moved) {
        const dx = e.clientX - drag.lastX
        const dy = e.clientY - drag.lastY
        drag.lastX = e.clientX
        drag.lastY = e.clientY
        if (dx !== 0 || dy !== 0) {
          const rect = containerRef.current?.getBoundingClientRect()
          const refSize = rect && rect.width > 0 ? rect.width : GIZMO_VIEWBOX_SIZE
          viewer?.orbitBy(dx, dy, refSize)
          onInteract?.()
        }
      }
      return
    }
    const pt = clientToSvg(e.clientX, e.clientY)
    const hit = pt ? hitTestGizmoAxes(nodes, pt.svgX, pt.svgY) : null
    setHoverAxis(hit ? hit.code : null)
  }

  const finishDrag = (e: PointerEvent<HTMLDivElement>, isCancel: boolean) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    dragRef.current = null
    setDragging(false)
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {}

    if (!isCancel && !drag.moved) {
      const pt = clientToSvg(e.clientX, e.clientY)
      const releaseHit = pt ? hitTestGizmoAxes(nodes, pt.svgX, pt.svgY) : null
      const targetAxis = releaseHit?.axis ?? drag.downAxis
      if (targetAxis) {
        suppressClickRef.current = true
        queueMicrotask(() => {
          suppressClickRef.current = false
        })
        viewer?.alignAxis(targetAxis)
        onInteract?.()
      }
    } else if (drag.moved) {
      suppressClickRef.current = true
      queueMicrotask(() => {
        suppressClickRef.current = false
      })
    }
  }

  const activeAxis = hoverAxis ?? focusAxis

  return (
    <div
      ref={containerRef}
      className={['gizmo', className].filter(Boolean).join(' ')}
      style={{
        position: 'relative',
        touchAction: 'none',
        userSelect: 'none',
        cursor: dragging ? 'grabbing' : 'grab',
      }}
      data-hovered-axis={hoverAxis ?? undefined}
      data-dragging={dragging ? 'true' : undefined}
      role="group"
      aria-label={
        lang === 'zh'
          ? '三维视角坐标指示器（点击轴向对齐，拖动旋转）'
          : '3D orientation gizmo (click axis to align, drag to orbit)'
      }
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={e => finishDrag(e, false)}
      onPointerCancel={e => finishDrag(e, true)}
      onLostPointerCapture={e => finishDrag(e, true)}
      onPointerLeave={() => {
        if (!dragRef.current) setHoverAxis(null)
      }}
    >
      <svg
        ref={svgRef}
        className="gizmo-svg"
        viewBox="0 0 96 96"
        aria-hidden="true"
        style={{ width: '100%', height: '100%', display: 'block', overflow: 'visible', pointerEvents: 'none' }}
      >
        <defs>
          <linearGradient id={`${uid}-grad-X`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#c23c38" />
            <stop offset="100%" stopColor="#a32d29" />
          </linearGradient>
          <linearGradient id={`${uid}-grad-Y`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#1f824e" />
            <stop offset="100%" stopColor="#156339" />
          </linearGradient>
          <linearGradient id={`${uid}-grad-Z`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#2c6ec4" />
            <stop offset="100%" stopColor="#1d5199" />
          </linearGradient>
        </defs>
        <circle
          className="gizmo-backdrop"
          cx={GIZMO_CENTER}
          cy={GIZMO_CENTER}
          r={42}
          fill={activeAxis || dragging ? 'var(--gizmo-bg-active, var(--gizmo-bg, rgba(22, 31, 28, 0.78)))' : 'var(--gizmo-bg, rgba(18, 25, 23, 0.56))'}
          stroke={activeAxis || dragging ? 'var(--gizmo-border-active, var(--gizmo-border, rgba(166, 184, 177, 0.45)))' : 'var(--gizmo-border, rgba(166, 184, 177, 0.28))'}
          strokeWidth={1}
        />
        <circle
          className="gizmo-reticle"
          cx={GIZMO_CENTER}
          cy={GIZMO_CENTER}
          r={GIZMO_RADIUS}
          fill="none"
          stroke="var(--gizmo-reticle, rgba(166, 184, 177, 0.18))"
          strokeWidth={0.75}
        />
        <circle
          className="gizmo-hub"
          cx={GIZMO_CENTER}
          cy={GIZMO_CENTER}
          r={GIZMO_HUB_RADIUS}
          fill="var(--gizmo-hub, #131a18)"
          stroke="var(--gizmo-border-active, var(--gizmo-border, rgba(166, 184, 177, 0.55)))"
          strokeWidth={1}
        />
        {nodes.map(node => {
          const isHovered = hoverAxis === node.code
          const isFocused = focusAxis === node.code
          const active = isHovered || isFocused
          const depthNorm = (node.vz + 1) * 0.5
          const r = active ? (node.positive ? 10.2 : 9.2) : node.r
          const stemOpacity = node.positive ? 0.55 + 0.45 * depthNorm : 0.28 + 0.34 * depthNorm
          const puckOpacity = active ? 1 : node.positive ? 0.78 + 0.22 * depthNorm : 0.56 + 0.38 * depthNorm
          const dist = Math.hypot(node.x - GIZMO_CENTER, node.y - GIZMO_CENTER)
          const showStem = dist > GIZMO_HUB_RADIUS + r + 0.5
          const ux = showStem ? (node.x - GIZMO_CENTER) / dist : 0
          const uy = showStem ? (node.y - GIZMO_CENTER) / dist : 0
          return (
            <g key={node.code} data-gizmo-node={node.code} opacity={puckOpacity}>
              {showStem && (
                <line
                  className="gizmo-stem"
                  x1={GIZMO_CENTER + ux * GIZMO_HUB_RADIUS}
                  y1={GIZMO_CENTER + uy * GIZMO_HUB_RADIUS}
                  x2={node.x - ux * r}
                  y2={node.y - uy * r}
                  stroke={node.color}
                  strokeWidth={node.positive ? 1.9 : 1.1}
                  strokeLinecap="butt"
                  opacity={stemOpacity}
                />
              )}
              {node.positive ? (
                <>
                  <circle
                    cx={node.x}
                    cy={node.y}
                    r={r}
                    fill={`url(#${uid}-grad-${node.family})`}
                    stroke={active ? 'var(--gizmo-ink, #ecf2ef)' : 'var(--gizmo-pos-stroke, rgba(236, 242, 239, 0.35))'}
                    strokeWidth={active ? 1.35 : 0.85}
                  />
                  <circle
                    cx={node.x}
                    cy={node.y}
                    r={Math.max(0.5, r - 0.85)}
                    fill="none"
                    stroke={node.strokeColor}
                    strokeOpacity={active ? 0.55 : 0.32}
                    strokeWidth={0.75}
                  />
                </>
              ) : (
                <circle
                  cx={node.x}
                  cy={node.y}
                  r={r}
                  fill={active ? node.color : 'var(--gizmo-neg-fill, rgba(19, 26, 24, 0.88))'}
                  fillOpacity={active ? 0.92 : 1}
                  stroke={active ? 'var(--gizmo-ink, ' + node.strokeColor + ')' : node.color}
                  strokeWidth={active ? 1.5 : 1.35}
                />
              )}
              {isFocused && (
                <circle
                  className="gizmo-focus-ring"
                  cx={node.x}
                  cy={node.y}
                  r={r + 2.6}
                  fill="none"
                  stroke="var(--focus, #6bc4ff)"
                  strokeWidth={1.6}
                />
              )}
              {(node.positive || active) && (
                <text
                  x={node.x}
                  y={node.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="#ffffff"
                  fontSize={node.positive ? 8.6 : 7.4}
                  fontWeight={650}
                  fontFamily="var(--mono, ui-monospace, monospace)"
                  style={{ pointerEvents: 'none', userSelect: 'none' }}
                >
                  {node.label}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      {nodes.map(node => (
        <button
          key={node.code}
          type="button"
          className="gizmo-axis"
          data-axis={node.code}
          aria-label={axisAriaLabel(node.axis, lang)}
          title={axisHintLabel(node.axis, lang)}
          onFocus={() => {
            if (!pointerRecentRef.current) setFocusAxis(node.code)
          }}
          onBlur={() => setFocusAxis(prev => (prev === node.code ? null : prev))}
          onClick={() => {
            if (suppressClickRef.current) return
            viewer?.alignAxis(node.axis)
            onInteract?.()
          }}
          style={{
            position: 'absolute',
            left: `${(node.x / GIZMO_VIEWBOX_SIZE) * 100}%`,
            top: `${(node.y / GIZMO_VIEWBOX_SIZE) * 100}%`,
            width: '22px',
            height: '22px',
            minWidth: 0,
            minHeight: 0,
            padding: 0,
            margin: 0,
            transform: 'translate(-50%, -50%)',
            borderRadius: '50%',
            border: 'none',
            background: 'transparent',
            color: 'transparent',
            cursor: dragging ? 'grabbing' : 'pointer',
          }}
        />
      ))}
      {activeAxis && (
        <span
          className="gizmo-hint"
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: '50%',
            bottom: '100%',
            transform: 'translateX(-50%)',
            marginBottom: '4px',
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
          }}
        >
          {axisHintLabel(AXIS_CODE_TO_KEY[activeAxis], lang)}
        </span>
      )}
    </div>
  )
}
