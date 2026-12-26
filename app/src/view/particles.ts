import type { Geometry } from '../mesh/buffers.ts'
import { tint, type Look, type TransitionMode, type TransitionReason } from './style.ts'

export type { TransitionMode, TransitionReason }

export const PARTICLE_BUDGET_GPU = 20_000
export const PARTICLE_BUDGET_CPU = 5_000
export const TRANSITION_SPEED_MIN = 0.25
export const TRANSITION_SPEED_MAX = 4

export type TransitionPhase = 'idle' | 'dissolving' | 'morphing' | 'settling'

export type TransitionTiming = {
  enabled: boolean
  dissolveSpeed: number
  flightSpeed: number
  settleSpeed: number
}

export const DEFAULT_TRANSITION_TIMING: TransitionTiming = {
  enabled: true,
  dissolveSpeed: 1,
  flightSpeed: 1,
  settleSpeed: 1,
}

export type TransitionSchedule = {
  dissolveTail: number
  flightDelay: number
  flightSpan: number
  settleStart: number
  settleSeconds: number
  totalMorphToIdle: number
}

export type TransitionProfile = {
  flightSeconds: number
  staggerSeconds: number
  dissolveSeconds: number
  meshFadeOutSeconds: number
  settleSeconds: number
  swirl: number
}

export type ParticleField = {
  count: number
  pos: Float32Array
  col: Float32Array
  delay: Float32Array
  boundingRadius: number
}

export type FlightParams = {
  t: number
  flightSeconds: number
  staggerSeconds: number
  swirl: number
  invScale: number
  dissolveScatter?: number
  dissolve?: number
  settle?: number
}

const clamp = (v: number, lo = 0, hi = 1): number => (v < lo ? lo : v > hi ? hi : v)

const PROFILES: Record<TransitionReason, TransitionProfile> = {
  'knot-switch': {
    flightSeconds: 1.35,
    staggerSeconds: 0.55,
    dissolveSeconds: 0.36,
    meshFadeOutSeconds: 0.36,
    settleSeconds: 0.48,
    swirl: 0.34,
  },
  'braid-edit': {
    flightSeconds: 0.9,
    staggerSeconds: 0.35,
    dissolveSeconds: 0.26,
    meshFadeOutSeconds: 0.26,
    settleSeconds: 0.34,
    swirl: 0.24,
  },
  'reduction-toggle': {
    flightSeconds: 1.05,
    staggerSeconds: 0.4,
    dissolveSeconds: 0.3,
    meshFadeOutSeconds: 0.3,
    settleSeconds: 0.4,
    swirl: 0.28,
  },
  'layout-morph': {
    flightSeconds: 0,
    staggerSeconds: 0,
    dissolveSeconds: 0,
    meshFadeOutSeconds: 0,
    settleSeconds: 0,
    swirl: 0,
  },
  none: {
    flightSeconds: 0,
    staggerSeconds: 0,
    dissolveSeconds: 0,
    meshFadeOutSeconds: 0,
    settleSeconds: 0,
    swirl: 0,
  },
}

export function sanitizeTransitionSpeed(v: unknown, fallback = 1): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return clamp(v, TRANSITION_SPEED_MIN, TRANSITION_SPEED_MAX)
}

export function sanitizeTransitionTiming(timing?: Partial<TransitionTiming>): TransitionTiming {
  return {
    enabled: timing?.enabled ?? DEFAULT_TRANSITION_TIMING.enabled,
    dissolveSpeed: sanitizeTransitionSpeed(timing?.dissolveSpeed, DEFAULT_TRANSITION_TIMING.dissolveSpeed),
    flightSpeed: sanitizeTransitionSpeed(timing?.flightSpeed, DEFAULT_TRANSITION_TIMING.flightSpeed),
    settleSpeed: sanitizeTransitionSpeed(timing?.settleSpeed, DEFAULT_TRANSITION_TIMING.settleSpeed),
  }
}

export function speedFromExponent(exp: number): number {
  const e = clamp(Number.isFinite(exp) ? exp : 0, -2, 2)
  const raw = Math.pow(2, e)
  return raw < 1 ? Math.round(raw * 100) / 100 : raw < 2 ? Math.round(raw * 20) / 20 : Math.round(raw * 10) / 10
}

export function exponentFromSpeed(speed: number): number {
  return Math.log2(sanitizeTransitionSpeed(speed, 1))
}

export function computeTransitionSchedule(profile: TransitionProfile, handoffAlpha: number): TransitionSchedule {
  const alpha = clamp(Number.isFinite(handoffAlpha) ? handoffAlpha : 0, 0, 1)
  const dissolveTail = Math.max(0, profile.meshFadeOutSeconds * alpha)
  const flightSpan = Math.max(0, profile.staggerSeconds + profile.flightSeconds * 1.18)
  const flightDelay = dissolveTail * 0.78
  const settleOverlap = Math.min(profile.settleSeconds * 0.25, flightSpan * 0.18, 0.16)
  const settleStart = Math.max(dissolveTail, flightDelay + Math.max(0, flightSpan - settleOverlap))
  const settleSeconds = Math.max(0, profile.settleSeconds)
  return {
    dissolveTail,
    flightDelay,
    flightSpan,
    settleStart,
    settleSeconds,
    totalMorphToIdle: settleStart + settleSeconds,
  }
}

export function permuteParticleField(src: ParticleField): ParticleField {
  const n = Math.max(0, Math.min(src.count, Math.floor(src.pos.length / 4)))
  const shift = n <= 1 ? 0 : Math.max(1, Math.floor(n * 0.3819660113)) % n
  const pos = new Float32Array(n * 4)
  const col = new Float32Array(n * 4)
  const delay = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const s = (i + shift) % n
    const io = i * 4
    const so = s * 4
    pos[io] = src.pos[so]
    pos[io + 1] = src.pos[so + 1]
    pos[io + 2] = src.pos[so + 2]
    pos[io + 3] = src.pos[so + 3]
    col[io] = src.col[so]
    col[io + 1] = src.col[so + 1]
    col[io + 2] = src.col[so + 2]
    col[io + 3] = src.col[so + 3]
    delay[i] = src.delay[s]
  }
  return { count: n, pos, col, delay, boundingRadius: src.boundingRadius }
}

export function transitionProfileFor(reason: TransitionReason, timing?: Partial<TransitionTiming>): TransitionProfile {
  if (reason === 'none' || timing?.enabled === false) return { ...PROFILES.none }
  const base = PROFILES[reason]
  const t = sanitizeTransitionTiming(timing)
  return {
    flightSeconds: base.flightSeconds / t.flightSpeed,
    staggerSeconds: base.staggerSeconds / t.flightSpeed,
    dissolveSeconds: base.dissolveSeconds / t.dissolveSpeed,
    meshFadeOutSeconds: base.meshFadeOutSeconds / t.dissolveSpeed,
    settleSeconds: base.settleSeconds / t.settleSpeed,
    swirl: base.swirl,
  }
}

export function hexRgb(hex: string): [number, number, number] {
  const raw = String(hex || '').replace('#', '').trim()
  const full =
    raw.length === 3
      ? raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]
      : raw.padEnd(6, '0').slice(0, 6)
  const r = parseInt(full.slice(0, 2), 16)
  const g = parseInt(full.slice(2, 4), 16)
  const b = parseInt(full.slice(4, 6), 16)
  return [
    (Number.isFinite(r) ? r : 0) / 255,
    (Number.isFinite(g) ? g : 0) / 255,
    (Number.isFinite(b) ? b : 0) / 255,
  ]
}

const luma = (rgb: readonly [number, number, number]): number =>
  0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]

export function isLightGround(groundHex: string): boolean {
  return luma(hexRgb(groundHex)) > 0.5
}

export function legibleColor(
  rgb: readonly [number, number, number],
  light: boolean,
  ink: readonly [number, number, number],
): [number, number, number] {
  const r = clamp(Number.isFinite(rgb[0]) ? rgb[0] : 0)
  const g = clamp(Number.isFinite(rgb[1]) ? rgb[1] : 0)
  const b = clamp(Number.isFinite(rgb[2]) ? rgb[2] : 0)
  const l = luma([r, g, b])
  const maxC = Math.max(r, g, b)
  const minC = Math.min(r, g, b)
  const flat = maxC - minC < 0.08
  if (flat) {
    if (light) return l > 0.55 ? [clamp(ink[0]), clamp(ink[1]), clamp(ink[2])] : [r, g, b]
    return l < 0.5 ? [clamp(ink[0]), clamp(ink[1]), clamp(ink[2])] : [r, g, b]
  }
  if (light && l > 0.42) {
    const s = 0.42 / l
    return [clamp(r * s), clamp(g * s), clamp(b * s)]
  }
  if (!light && l < 0.3) {
    const k = (0.3 - l) / Math.max(1e-6, 1 - l)
    return [clamp(r + (1 - r) * k), clamp(g + (1 - g) * k), clamp(b + (1 - b) * k)]
  }
  return [r, g, b]
}

export function createParticleSeeds(count = PARTICLE_BUDGET_GPU, seed = 20260101): Float32Array {
  const n = Math.max(0, Math.floor(count))
  const out = new Float32Array(n * 4)
  let a = seed >>> 0
  for (let i = 0; i < out.length; i++) {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    out[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return out
}

export function selectStratifiedIndices(
  field: ParticleField,
  seeds: Float32Array,
  budget = PARTICLE_BUDGET_CPU,
): Uint32Array {
  const count = Math.max(0, Math.min(field.count, Math.floor(field.pos.length / 4)))
  const cap = Math.max(0, Math.floor(budget))
  if (count === 0 || cap === 0) return new Uint32Array(0)
  if (count <= cap) {
    const all = new Uint32Array(count)
    for (let i = 0; i < count; i++) all[i] = i
    return all
  }
  const picks = new Uint32Array(cap)
  const seedLen = seeds.length
  for (let k = 0; k < cap; k++) {
    const lo = Math.floor((k * count) / cap)
    const hi = Math.floor(((k + 1) * count) / cap)
    const span = Math.max(1, hi - lo)
    const sIdx = lo * 4 + 1
    const s = sIdx < seedLen ? seeds[sIdx] : ((k * 0.6180339887) % 1)
    picks[k] = lo + Math.min(span - 1, Math.floor(clamp(s, 0, 0.999999) * span))
  }
  return picks
}

function binarySearchCdf(cdf: Float64Array, target: number): number {
  let lo = 0
  let hi = cdf.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (cdf[mid] <= target) lo = mid + 1
    else hi = mid
  }
  return lo
}

function evenSpherePoint(i: number, n: number): [number, number, number] {
  const y = 1 - (2 * i + 1) / Math.max(1, n)
  const r = Math.sqrt(Math.max(0, 1 - y * y))
  const theta = i * 2.399963229728653
  return [Math.cos(theta) * r, y, Math.sin(theta) * r]
}

export function sampleKnotField(
  model: Geometry,
  look: Look,
  count: number,
  seeds: Float32Array,
): ParticleField {
  const n = Math.max(0, Math.floor(count))
  const rawRadius =
    typeof model.boundingRadius === 'number' && Number.isFinite(model.boundingRadius) && model.boundingRadius >= 0
      ? model.boundingRadius
      : 0

  if (n === 0) {
    return {
      count: 0,
      pos: new Float32Array(0),
      col: new Float32Array(0),
      delay: new Float32Array(0),
      boundingRadius: rawRadius,
    }
  }

  const posOut = new Float32Array(n * 4)
  const colOut = new Float32Array(n * 4)
  const delayOut = new Float32Array(n)

  const positions = model.positions
  const faces = model.faces
  const loops = model.loops
  const fieldAttr = model.field
  const vertCount = Math.floor(positions.length / 3)

  let midX = 0
  let midY = 0
  let midZ = 0
  if (
    model.min &&
    model.max &&
    model.min.length >= 3 &&
    model.max.length >= 3 &&
    Number.isFinite(model.min[0] + model.min[1] + model.min[2] + model.max[0] + model.max[1] + model.max[2])
  ) {
    midX = 0.5 * (model.min[0] + model.max[0])
    midY = 0.5 * (model.min[1] + model.max[1])
    midZ = 0.5 * (model.min[2] + model.max[2])
  } else if (vertCount > 0) {
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    for (let i = 0; i < vertCount; i++) {
      const o = i * 3
      const x = positions[o], y = positions[o + 1], z = positions[o + 2]
      if (!Number.isFinite(x + y + z)) continue
      if (x < minX) minX = x; if (x > maxX) maxX = x
      if (y < minY) minY = y; if (y > maxY) maxY = y
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
    }
    if (Number.isFinite(minX + maxX)) {
      midX = 0.5 * (minX + maxX)
      midY = 0.5 * (minY + maxY)
      midZ = 0.5 * (minZ + maxZ)
    }
  }

  let effectiveRadius = rawRadius
  if (effectiveRadius === 0 && vertCount > 0) {
    let maxSq = 0
    for (let i = 0; i < vertCount; i++) {
      const o = i * 3
      const dx = positions[o] - midX
      const dy = positions[o + 1] - midY
      const dz = positions[o + 2] - midZ
      const d2 = dx * dx + dy * dy + dz * dz
      if (Number.isFinite(d2) && d2 > maxSq) maxSq = d2
    }
    effectiveRadius = Math.sqrt(maxSq)
  }

  const scale = Math.min(12, Math.max(0.8, effectiveRadius))
  const surfRadius = 0.0044 * scale
  const boundRadius = 0.0064 * scale

  const light = isLightGround(look.ground)
  const ink: readonly [number, number, number] = light ? [0.075, 0.125, 0.11] : [0.925, 0.95, 0.94]
  const frontRgb = legibleColor(hexRgb(look.front), light, ink)
  const backRgb = legibleColor(hexRgb(look.twoSided ? look.back : look.front), light, ink)
  const edgeRgb = legibleColor(hexRgb(look.edge), light, ink)
  const tintRgbs = tint.map((h) => legibleColor(hexRgb(h), light, ink))
  const componentPalette = [edgeRgb, ...tintRgbs]

  const seedCount = Math.floor(seeds.length / 4)
  const getSeed = (idx: number, comp: number): number => {
    if (seedCount > 0) return seeds[(idx % seedCount) * 4 + comp]
    return ((idx * 0.6180339887 + comp * 0.3819660113) % 1 + 1) % 1
  }

  const wantSurface = Boolean(look.surface || look.wire)
  const wantBoundary = Boolean(look.boundary)

  // Pre-build surface triangle area CDF if needed
  const faceCount = vertCount >= 3 ? Math.floor(faces.length / 3) : 0
  let faceCdf: Float64Array | null = null
  let totalArea = 0
  if (wantSurface && faceCount > 0) {
    faceCdf = new Float64Array(faceCount)
    for (let f = 0; f < faceCount; f++) {
      const o = f * 3
      const a = faces[o]
      const b = faces[o + 1]
      const c = faces[o + 2]
      let area = 0
      if (a < vertCount && b < vertCount && c < vertCount) {
        const a3 = a * 3, b3 = b * 3, c3 = c * 3
        const abx = positions[b3] - positions[a3]
        const aby = positions[b3 + 1] - positions[a3 + 1]
        const abz = positions[b3 + 2] - positions[a3 + 2]
        const acx = positions[c3] - positions[a3]
        const acy = positions[c3 + 1] - positions[a3 + 1]
        const acz = positions[c3 + 2] - positions[a3 + 2]
        const cx = aby * acz - abz * acy
        const cy = abz * acx - abx * acz
        const cz = abx * acy - aby * acx
        const len = Math.hypot(cx, cy, cz)
        if (Number.isFinite(len) && len > 0) area = 0.5 * len
      }
      totalArea += area
      faceCdf[f] = totalArea
    }
  }
  const hasSurface = totalArea > 0 && faceCdf !== null

  // Pre-build boundary segment arc-length CDF if needed
  let segA: Uint32Array | null = null
  let segB: Uint32Array | null = null
  let segLoop: Uint16Array | null = null
  let segCdf: Float64Array | null = null
  let totalLen = 0
  let segCount = 0
  if (wantBoundary && vertCount > 0 && loops.length > 0) {
    let rawSegs = 0
    for (let l = 0; l < loops.length; l++) {
      if (loops[l].length >= 2) rawSegs += loops[l].length
    }
    if (rawSegs > 0) {
      segA = new Uint32Array(rawSegs)
      segB = new Uint32Array(rawSegs)
      segLoop = new Uint16Array(rawSegs)
      segCdf = new Float64Array(rawSegs)
      for (let l = 0; l < loops.length; l++) {
        const loop = loops[l]
        const len = loop.length
        if (len < 2) continue
        for (let k = 0; k < len; k++) {
          const u = loop[k]
          const v = loop[k + 1 < len ? k + 1 : 0]
          if (u >= vertCount || v >= vertCount) continue
          const u3 = u * 3, v3 = v * 3
          const d = Math.hypot(
            positions[v3] - positions[u3],
            positions[v3 + 1] - positions[u3 + 1],
            positions[v3 + 2] - positions[u3 + 2],
          )
          if (Number.isFinite(d) && d > 0) {
            totalLen += d
            segA[segCount] = u
            segB[segCount] = v
            segLoop[segCount] = l
            segCdf[segCount] = totalLen
            segCount++
          }
        }
      }
    }
  }
  const hasBoundary = totalLen > 0 && segCount > 0 && segCdf !== null

  let surfaceCount = 0
  let boundaryCount = 0
  if (hasSurface && hasBoundary) {
    surfaceCount = Math.round(n * 0.68)
    boundaryCount = n - surfaceCount
  } else if (hasSurface) {
    surfaceCount = n
  } else if (hasBoundary) {
    boundaryCount = n
  }

  const hasField = fieldAttr && fieldAttr.length >= vertCount * 2
  const surfBaseGlow = light ? 0.44 : 0.38
  const boundGlow = light ? 0.78 : 0.68

  const writeParticle = (
    i: number,
    px: number,
    py: number,
    pz: number,
    radius: number,
    rgb: readonly [number, number, number],
    glow: number,
    jitterSeed: number,
  ): void => {
    const o = i * 4
    posOut[o] = Number.isFinite(px) ? px : midX
    posOut[o + 1] = Number.isFinite(py) ? py : midY
    posOut[o + 2] = Number.isFinite(pz) ? pz : midZ
    posOut[o + 3] = radius
    colOut[o] = rgb[0]
    colOut[o + 1] = rgb[1]
    colOut[o + 2] = rgb[2]
    colOut[o + 3] = clamp(glow, 0.12, 1)
    const dist = Math.hypot(posOut[o] - midX, posOut[o + 1] - midY, posOut[o + 2] - midZ)
    const normDist = clamp(dist / scale, 0, 1)
    delayOut[i] = clamp(0.65 * normDist + 0.35 * jitterSeed, 0, 1)
  }

  // 1. Sample Seifert surface triangles
  if (surfaceCount > 0 && faceCdf) {
    for (let k = 0; k < surfaceCount; k++) {
      const i = k
      const s0 = getSeed(i, 0)
      const s1 = getSeed(i, 1)
      const s2 = getSeed(i, 2)
      const s3 = getSeed(i, 3)

      const targetArea = Math.min(totalArea - 1e-12, ((k + s0) / surfaceCount) * totalArea)
      const fIdx = binarySearchCdf(faceCdf, targetArea)
      const fo = fIdx * 3
      const a = faces[fo]
      const b = faces[fo + 1]
      const c = faces[fo + 2]

      const sq = Math.sqrt(clamp(s1, 0, 1))
      const u = 1 - sq
      const v = sq * clamp(s2, 0, 1)
      const w = 1 - u - v

      const a3 = a * 3, b3 = b * 3, c3 = c * 3
      const px = u * positions[a3] + v * positions[b3] + w * positions[c3]
      const py = u * positions[a3 + 1] + v * positions[b3 + 1] + w * positions[c3 + 1]
      const pz = u * positions[a3 + 2] + v * positions[b3 + 2] + w * positions[c3 + 2]

      let glow = surfBaseGlow
      if (hasField) {
        const uHarm = u * fieldAttr[a * 2] + v * fieldAttr[b * 2] + w * fieldAttr[c * 2]
        const kCurv = u * fieldAttr[a * 2 + 1] + v * fieldAttr[b * 2 + 1] + w * fieldAttr[c * 2 + 1]
        if (Number.isFinite(uHarm + kCurv)) {
          glow = surfBaseGlow * (0.85 + 0.3 * (1 - clamp(uHarm)) + 0.15 * clamp(kCurv))
        }
      }
      const rgb = s3 < 0.6 ? frontRgb : backRgb
      writeParticle(i, px, py, pz, surfRadius, rgb, glow, s3)
    }
  }

  // 2. Sample boundary cord loops
  if (boundaryCount > 0 && segCdf && segA && segB && segLoop) {
    const activeCdf = segCdf.subarray(0, segCount)
    for (let k = 0; k < boundaryCount; k++) {
      const i = surfaceCount + k
      const s0 = getSeed(i, 0)
      const s1 = getSeed(i, 1)
      const s3 = getSeed(i, 3)

      const targetLen = Math.min(totalLen - 1e-12, ((k + s0) / boundaryCount) * totalLen)
      const sIdx = binarySearchCdf(activeCdf, targetLen)
      const u = segA[sIdx]
      const v = segB[sIdx]
      const l = segLoop[sIdx]
      const tSeg = clamp(s1, 0, 1)
      const u3 = u * 3, v3 = v * 3
      const px = positions[u3] + (positions[v3] - positions[u3]) * tSeg
      const py = positions[u3 + 1] + (positions[v3 + 1] - positions[u3 + 1]) * tSeg
      const pz = positions[u3 + 2] + (positions[v3 + 2] - positions[u3 + 2]) * tSeg

      const rgb = look.colors ? componentPalette[l % componentPalette.length] : edgeRgb
      writeParticle(i, px, py, pz, boundRadius, rgb, boundGlow, s3)
    }
  }

  // 3. Graceful fallback when both surface and boundary sampling produced 0 particles
  // (e.g. look.surface=false && look.boundary=false && look.wire=false, or empty/degenerate geometry)
  if (surfaceCount === 0 && boundaryCount === 0) {
    if (vertCount > 0) {
      for (let i = 0; i < n; i++) {
        const s0 = getSeed(i, 0)
        const s3 = getSeed(i, 3)
        const vIdx = Math.min(vertCount - 1, Math.floor(((i + s0) / n) * vertCount))
        const v3 = vIdx * 3
        const px = positions[v3]
        const py = positions[v3 + 1]
        const pz = positions[v3 + 2]
        const rgb = wantBoundary ? edgeRgb : (s3 < 0.6 ? frontRgb : backRgb)
        writeParticle(i, px, py, pz, surfRadius, rgb, surfBaseGlow, s3)
      }
    } else {
      const sphereR = Math.max(0.5, scale * 0.35)
      for (let i = 0; i < n; i++) {
        const s3 = getSeed(i, 3)
        const [sx, sy, sz] = evenSpherePoint(i, n)
        writeParticle(
          i,
          midX + sx * sphereR,
          midY + sy * sphereR,
          midZ + sz * sphereR,
          surfRadius,
          ink,
          surfBaseGlow,
          s3,
        )
      }
    }
  }

  return {
    count: n,
    pos: posOut,
    col: colOut,
    delay: delayOut,
    boundingRadius: rawRadius,
  }
}

export function sampleDiffKnotField(
  model: Geometry,
  look: Look,
  count: number,
  seeds: Float32Array,
  vertexWeights: Float32Array,
): ParticleField {
  const n = Math.max(0, Math.floor(count))
  const rawRadius =
    typeof model.boundingRadius === 'number' && Number.isFinite(model.boundingRadius) && model.boundingRadius >= 0
      ? model.boundingRadius
      : 0

  if (n === 0) {
    return {
      count: 0,
      pos: new Float32Array(0),
      col: new Float32Array(0),
      delay: new Float32Array(0),
      boundingRadius: rawRadius,
    }
  }

  const positions = model.positions
  const faces = model.faces
  const loops = model.loops
  const fieldAttr = model.field
  const vertCount = Math.floor(positions.length / 3)

  if (!vertexWeights || vertexWeights.length < vertCount || vertCount === 0) {
    return sampleKnotField(model, look, count, seeds)
  }

  let midX = 0
  let midY = 0
  let midZ = 0
  if (
    model.min &&
    model.max &&
    model.min.length >= 3 &&
    model.max.length >= 3 &&
    Number.isFinite(model.min[0] + model.min[1] + model.min[2] + model.max[0] + model.max[1] + model.max[2])
  ) {
    midX = 0.5 * (model.min[0] + model.max[0])
    midY = 0.5 * (model.min[1] + model.max[1])
    midZ = 0.5 * (model.min[2] + model.max[2])
  } else {
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    for (let i = 0; i < vertCount; i++) {
      const o = i * 3
      const x = positions[o], y = positions[o + 1], z = positions[o + 2]
      if (!Number.isFinite(x + y + z)) continue
      if (x < minX) minX = x; if (x > maxX) maxX = x
      if (y < minY) minY = y; if (y > maxY) maxY = y
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
    }
    if (Number.isFinite(minX + maxX)) {
      midX = 0.5 * (minX + maxX)
      midY = 0.5 * (minY + maxY)
      midZ = 0.5 * (minZ + maxZ)
    }
  }

  let effectiveRadius = rawRadius
  if (effectiveRadius === 0) {
    let maxSq = 0
    for (let i = 0; i < vertCount; i++) {
      const o = i * 3
      const dx = positions[o] - midX
      const dy = positions[o + 1] - midY
      const dz = positions[o + 2] - midZ
      const d2 = dx * dx + dy * dy + dz * dz
      if (Number.isFinite(d2) && d2 > maxSq) maxSq = d2
    }
    effectiveRadius = Math.sqrt(maxSq)
  }

  const wantSurface = Boolean(look.surface || look.wire)
  const wantBoundary = Boolean(look.boundary)

  const faceCount = vertCount >= 3 ? Math.floor(faces.length / 3) : 0
  let activeFaces: Uint32Array | null = null
  let faceCdf: Float64Array | null = null
  let activeFaceCount = 0
  let totalAreaWeight = 0

  if (wantSurface && faceCount > 0) {
    activeFaces = new Uint32Array(faceCount)
    faceCdf = new Float64Array(faceCount)
    for (let f = 0; f < faceCount; f++) {
      const o = f * 3
      const a = faces[o]
      const b = faces[o + 1]
      const c = faces[o + 2]
      if (a >= vertCount || b >= vertCount || c >= vertCount) continue
      const wa = vertexWeights[a]
      const wb = vertexWeights[b]
      const wc = vertexWeights[c]
      const w = (wa + wb + wc) / 3
      if (!Number.isFinite(w) || w <= 0.05) continue
      const a3 = a * 3, b3 = b * 3, c3 = c * 3
      const abx = positions[b3] - positions[a3]
      const aby = positions[b3 + 1] - positions[a3 + 1]
      const abz = positions[b3 + 2] - positions[a3 + 2]
      const acx = positions[c3] - positions[a3]
      const acy = positions[c3 + 1] - positions[a3 + 1]
      const acz = positions[c3 + 2] - positions[a3 + 2]
      const cx = aby * acz - abz * acy
      const cy = abz * acx - abx * acz
      const cz = abx * acy - aby * acx
      const len = Math.hypot(cx, cy, cz)
      if (Number.isFinite(len) && len > 0) {
        totalAreaWeight += 0.5 * len * w
        activeFaces[activeFaceCount] = f
        faceCdf[activeFaceCount] = totalAreaWeight
        activeFaceCount++
      }
    }
  }
  const hasSurface = totalAreaWeight > 1e-6 && activeFaceCount > 0 && faceCdf !== null && activeFaces !== null

  let segA: Uint32Array | null = null
  let segB: Uint32Array | null = null
  let segLoop: Uint16Array | null = null
  let segCdf: Float64Array | null = null
  let totalLenWeight = 0
  let segCount = 0

  if (wantBoundary && loops.length > 0) {
    let rawSegs = 0
    for (let l = 0; l < loops.length; l++) {
      if (loops[l].length >= 2) rawSegs += loops[l].length
    }
    if (rawSegs > 0) {
      segA = new Uint32Array(rawSegs)
      segB = new Uint32Array(rawSegs)
      segLoop = new Uint16Array(rawSegs)
      segCdf = new Float64Array(rawSegs)
      for (let l = 0; l < loops.length; l++) {
        const loop = loops[l]
        const len = loop.length
        if (len < 2) continue
        for (let k = 0; k < len; k++) {
          const u = loop[k]
          const v = loop[k + 1 < len ? k + 1 : 0]
          if (u >= vertCount || v >= vertCount) continue
          const wSeg = 0.5 * (vertexWeights[u] + vertexWeights[v])
          if (!Number.isFinite(wSeg) || wSeg <= 0.05) continue
          const u3 = u * 3, v3 = v * 3
          const d = Math.hypot(
            positions[v3] - positions[u3],
            positions[v3 + 1] - positions[u3 + 1],
            positions[v3 + 2] - positions[u3 + 2],
          )
          if (Number.isFinite(d) && d > 0) {
            totalLenWeight += d * wSeg
            segA[segCount] = u
            segB[segCount] = v
            segLoop[segCount] = l
            segCdf[segCount] = totalLenWeight
            segCount++
          }
        }
      }
    }
  }
  const hasBoundary = totalLenWeight > 1e-6 && segCount > 0 && segCdf !== null

  if (!hasSurface && !hasBoundary) {
    return sampleKnotField(model, look, count, seeds)
  }

  const posOut = new Float32Array(n * 4)
  const colOut = new Float32Array(n * 4)
  const delayOut = new Float32Array(n)

  const scale = Math.min(12, Math.max(0.8, effectiveRadius))
  const surfRadius = 0.0044 * scale
  const boundRadius = 0.0064 * scale

  const light = isLightGround(look.ground)
  const ink: readonly [number, number, number] = light ? [0.075, 0.125, 0.11] : [0.925, 0.95, 0.94]
  const frontRgb = legibleColor(hexRgb(look.front), light, ink)
  const backRgb = legibleColor(hexRgb(look.twoSided ? look.back : look.front), light, ink)
  const edgeRgb = legibleColor(hexRgb(look.edge), light, ink)
  const tintRgbs = tint.map((h) => legibleColor(hexRgb(h), light, ink))
  const componentPalette = [edgeRgb, ...tintRgbs]

  const seedCount = Math.floor(seeds.length / 4)
  const getSeed = (idx: number, comp: number): number => {
    if (seedCount > 0) return seeds[(idx % seedCount) * 4 + comp]
    return ((idx * 0.6180339887 + comp * 0.3819660113) % 1 + 1) % 1
  }

  let surfaceCount = 0
  let boundaryCount = 0
  if (hasSurface && hasBoundary) {
    surfaceCount = Math.round(n * 0.68)
    boundaryCount = n - surfaceCount
  } else if (hasSurface) {
    surfaceCount = n
  } else {
    boundaryCount = n
  }

  const hasField = fieldAttr && fieldAttr.length >= vertCount * 2
  const surfBaseGlow = light ? 0.44 : 0.38
  const boundGlow = light ? 0.78 : 0.68

  const writeParticle = (
    i: number,
    px: number,
    py: number,
    pz: number,
    radius: number,
    rgb: readonly [number, number, number],
    glow: number,
    jitterSeed: number,
  ): void => {
    const o = i * 4
    posOut[o] = Number.isFinite(px) ? px : midX
    posOut[o + 1] = Number.isFinite(py) ? py : midY
    posOut[o + 2] = Number.isFinite(pz) ? pz : midZ
    posOut[o + 3] = radius
    colOut[o] = rgb[0]
    colOut[o + 1] = rgb[1]
    colOut[o + 2] = rgb[2]
    colOut[o + 3] = clamp(glow, 0.12, 1)
    const dist = Math.hypot(posOut[o] - midX, posOut[o + 1] - midY, posOut[o + 2] - midZ)
    const normDist = clamp(dist / scale, 0, 1)
    delayOut[i] = clamp(0.65 * normDist + 0.35 * jitterSeed, 0, 1)
  }

  if (surfaceCount > 0 && faceCdf && activeFaces) {
    const activeCdf = faceCdf.subarray(0, activeFaceCount)
    for (let k = 0; k < surfaceCount; k++) {
      const i = k
      const s0 = getSeed(i, 0)
      const s1 = getSeed(i, 1)
      const s2 = getSeed(i, 2)
      const s3 = getSeed(i, 3)

      const targetArea = Math.min(totalAreaWeight - 1e-12, ((k + s0) / surfaceCount) * totalAreaWeight)
      const activeIdx = binarySearchCdf(activeCdf, targetArea)
      const fIdx = activeFaces[activeIdx]
      const fo = fIdx * 3
      const a = faces[fo]
      const b = faces[fo + 1]
      const c = faces[fo + 2]

      const sq = Math.sqrt(clamp(s1, 0, 1))
      const u = 1 - sq
      const v = sq * clamp(s2, 0, 1)
      const w = 1 - u - v

      const a3 = a * 3, b3 = b * 3, c3 = c * 3
      const px = u * positions[a3] + v * positions[b3] + w * positions[c3]
      const py = u * positions[a3 + 1] + v * positions[b3 + 1] + w * positions[c3 + 1]
      const pz = u * positions[a3 + 2] + v * positions[b3 + 2] + w * positions[c3 + 2]

      let glow = surfBaseGlow
      if (hasField) {
        const uHarm = u * fieldAttr[a * 2] + v * fieldAttr[b * 2] + w * fieldAttr[c * 2]
        const kCurv = u * fieldAttr[a * 2 + 1] + v * fieldAttr[b * 2 + 1] + w * fieldAttr[c * 2 + 1]
        if (Number.isFinite(uHarm + kCurv)) {
          glow = surfBaseGlow * (0.85 + 0.3 * (1 - clamp(uHarm)) + 0.15 * clamp(kCurv))
        }
      }
      const rgb = s3 < 0.6 ? frontRgb : backRgb
      writeParticle(i, px, py, pz, surfRadius, rgb, glow, s3)
    }
  }

  if (boundaryCount > 0 && segCdf && segA && segB && segLoop) {
    const activeCdf = segCdf.subarray(0, segCount)
    for (let k = 0; k < boundaryCount; k++) {
      const i = surfaceCount + k
      const s0 = getSeed(i, 0)
      const s1 = getSeed(i, 1)
      const s3 = getSeed(i, 3)

      const targetLen = Math.min(totalLenWeight - 1e-12, ((k + s0) / boundaryCount) * totalLenWeight)
      const sIdx = binarySearchCdf(activeCdf, targetLen)
      const u = segA[sIdx]
      const v = segB[sIdx]
      const l = segLoop[sIdx]
      const tSeg = clamp(s1, 0, 1)
      const u3 = u * 3, v3 = v * 3
      const px = positions[u3] + (positions[v3] - positions[u3]) * tSeg
      const py = positions[u3 + 1] + (positions[v3 + 1] - positions[u3 + 1]) * tSeg
      const pz = positions[u3 + 2] + (positions[v3 + 2] - positions[u3 + 2]) * tSeg

      const rgb = look.colors ? componentPalette[l % componentPalette.length] : edgeRgb
      writeParticle(i, px, py, pz, boundRadius, rgb, boundGlow, s3)
    }
  }

  return {
    count: n,
    pos: posOut,
    col: colOut,
    delay: delayOut,
    boundingRadius: rawRadius,
  }
}

export function evalParticleVisibility(
  fromDelay: number,
  toDelay: number,
  dissolve = 1,
  settle = 0,
): number {
  const fd = clamp(Number.isFinite(fromDelay) ? fromDelay : 0, 0, 1)
  const td = clamp(Number.isFinite(toDelay) ? toDelay : 0, 0, 1)
  const d = clamp(((Number.isFinite(dissolve) ? dissolve : 1) - fd * 0.52) / 0.48, 0, 1)
  const born = d * d * d * (d * (d * 6 - 15) + 10)
  const s = clamp(((Number.isFinite(settle) ? settle : 0) - 0.1 - td * 0.45) / 0.45, 0, 1)
  const vanish = s * s * s * (s * (s * 6 - 15) + 10)
  return born * (1 - vanish)
}

export function evalParticleFlight(
  fromPos: Float32Array,
  fromCol: Float32Array,
  toPos: Float32Array,
  toCol: Float32Array,
  delay: Float32Array,
  seeds: Float32Array,
  index: number,
  params: FlightParams,
  out8: Float32Array,
): void {
  const j = index * 4
  const seedCount = Math.floor(seeds.length / 4)
  const sj = seedCount > 0 ? (index % seedCount) * 4 : -1
  const s0 = sj >= 0 ? seeds[sj] : 0.5
  const s1 = sj >= 0 ? seeds[sj + 1] : 0.5
  const s2 = sj >= 0 ? seeds[sj + 2] : 0.5

  const d = index < delay.length ? delay[index] : 0
  let rawLife: number
  if (params.flightSeconds <= 1e-6) {
    rawLife = params.t > 0 ? 1 : 0
  } else {
    const denom = params.flightSeconds * (0.82 + 0.36 * s0)
    rawLife = clamp((params.t - d * params.staggerSeconds) / denom, 0, 1)
  }

  // Prompt departure, soft landing, C2 quintic smootherstep
  const life = 1 - Math.pow(1 - rawLife, 1.8)
  const e = life * life * life * (life * (life * 6 - 15) + 10)
  const mid = 4 * e * (1 - e)

  const fx = fromPos[j], fy = fromPos[j + 1], fz = fromPos[j + 2], fw = fromPos[j + 3]
  const tx = toPos[j], ty = toPos[j + 1], tz = toPos[j + 2], tw = toPos[j + 3]

  let px = fx + (tx - fx) * e
  let py = fy + (ty - fy) * e
  let pz = fz + (tz - fz) * e
  const pw = fw + (tw - fw) * e

  const invScale = Number.isFinite(params.invScale) && params.invScale > 0 ? params.invScale : 1
  const dist = Math.hypot(tx - fx, ty - fy, tz - fz)
  const reach = Math.min(1, dist * invScale * 0.7)

  const qx = px * invScale * 1.35 + s1 * 0.35
  const qy = py * invScale * 1.35 + s1 * 0.35
  const qz = pz * invScale * 1.35 + s1 * 0.35

  const scatter = params.dissolveScatter && params.dissolveScatter > 0 ? params.dissolveScatter : 0
  if (mid > 0 || scatter > 0) {
    // Divergence-free cross-axis curl drift (no axis depends on itself)
    const dx = Math.sin(qy * 1.7 + 1.3) + Math.cos(qz * 1.3)
    const dy = Math.sin(qz * 1.6 + 4.1) + Math.cos(qx * 1.4 + 0.7)
    const dz = Math.sin(qx * 1.5 + 2.2) + Math.cos(qy * 1.2 + 5.0)
    const swirlAmp = (mid * reach * params.swirl * (0.55 + 0.9 * s2)) / invScale
    const breathAmp = (scatter * 0.12 * (0.55 + 0.9 * s2)) / invScale
    const totalAmp = swirlAmp + breathAmp
    px += dx * totalAmp
    py += dy * totalAmp
    pz += dz * totalAmp
  }

  const fr = fromCol[j], fg = fromCol[j + 1], fb = fromCol[j + 2], fa = fromCol[j + 3]
  const tr = toCol[j], tg = toCol[j + 1], tb = toCol[j + 2], ta = toCol[j + 3]
  const r = fr + (tr - fr) * e
  const g = fg + (tg - fg) * e
  const b = fb + (tb - fb) * e
  const a = (fa + (ta - fa) * e) * (1 + mid * 0.35)

  out8[0] = px
  out8[1] = py
  out8[2] = pz
  out8[3] = pw
  out8[4] = r
  out8[5] = g
  out8[6] = b
  out8[7] = a
}

export function captureFlightSnapshot(
  from: ParticleField,
  to: ParticleField,
  seeds: Float32Array,
  params: FlightParams,
  target?: ParticleField,
): ParticleField {
  const count = Math.max(0, Math.min(from.count, to.count))
  const canReuse =
    target !== undefined &&
    target.pos.length >= count * 4 &&
    target.col.length >= count * 4 &&
    target.delay.length >= count

  const pos = canReuse ? target.pos : new Float32Array(count * 4)
  const col = canReuse ? target.col : new Float32Array(count * 4)
  const delay = canReuse ? target.delay : new Float32Array(count)
  const out8 = new Float32Array(8)

  for (let i = 0; i < count; i++) {
    evalParticleFlight(from.pos, from.col, to.pos, to.col, to.delay, seeds, i, params, out8)
    const o = i * 4
    pos[o] = out8[0]
    pos[o + 1] = out8[1]
    pos[o + 2] = out8[2]
    pos[o + 3] = out8[3]
    col[o] = out8[4]
    col[o + 1] = out8[5]
    col[o + 2] = out8[6]
    col[o + 3] = out8[7]
  }

  if (delay !== to.delay) {
    delay.set(to.delay.subarray(0, count))
  }

  const boundingRadius = to.boundingRadius > 0 ? to.boundingRadius : from.boundingRadius
  if (canReuse && target) {
    target.count = count
    target.boundingRadius = boundingRadius
    return target
  }
  return { count, pos, col, delay, boundingRadius }
}
