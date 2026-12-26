import type { Surface } from '../math/braid.ts'
import {
  build,
  buildFrame,
  computeDimsForQuality,
  defaults,
  interpolateHomotopyParams,
  layoutToHomotopyParams,
  maxFaces,
  normalizeLayout,
  type HomotopyParams,
  type Model,
  type Shape,
  type SurfaceInfo,
} from './model.ts'
import { buffers, capSegSubs, computeSegSubs, type Geometry } from './buffers.ts'

export const MORPH_SEGMENTS = 8 // K = 8 -> 9 keyframes (dt = 0.125)

export type MorphPose = {
  params: HomotopyParams
  shape: Shape
  rings: number
}

export type MorphKeyframe = {
  positions: Float32Array
  normals: Float32Array
  tubeVertices: Float32Array
  tubeNormals: Float32Array
  mid: [number, number, number]
  boundingRadius: number
}

export type LayoutMorphData = {
  keyframeCount: number
  times: Float32Array
  keyframes: MorphKeyframe[]
  poses: MorphPose[]
  base: Geometry
  toAo: Float32Array
  toField: Float32Array
  toTubeAo: Float32Array
  toTubeField: Float32Array
  fromShape: Shape
  toShape: Shape
  morphRefine: number
  finalRefined?: Geometry
  surfaceInfo?: SurfaceInfo
}

export type SelfIntersectionReport = {
  ok: boolean
  surfaceHits: number
  adjacentHits: number
  tubeClearanceViolations: number
  minTubeClearance: number
  reason?: string
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const smoother = (v: number) => {
  const t = clamp01(v)
  return t * t * t * (10 - 15 * t + 6 * t * t)
}

function orient2D(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

function segsIntersect2D(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean {
  const o1 = orient2D(ax, ay, bx, by, cx, cy)
  const o2 = orient2D(ax, ay, bx, by, dx, dy)
  const o3 = orient2D(cx, cy, dx, dy, ax, ay)
  const o4 = orient2D(cx, cy, dx, dy, bx, by)
  const eps = 1e-11
  if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
      ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) return true
  const onSeg = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    Math.abs(orient2D(px, py, qx, qy, rx, ry)) <= eps &&
    rx >= Math.min(px, qx) - eps && rx <= Math.max(px, qx) + eps &&
    ry >= Math.min(py, qy) - eps && ry <= Math.max(py, qy) + eps
  return (
    onSeg(ax, ay, bx, by, cx, cy) ||
    onSeg(ax, ay, bx, by, dx, dy) ||
    onSeg(cx, cy, dx, dy, ax, ay) ||
    onSeg(cx, cy, dx, dy, bx, by)
  )
}

function pointInTri2D(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
): boolean {
  const o1 = orient2D(ax, ay, bx, by, px, py)
  const o2 = orient2D(bx, by, cx, cy, px, py)
  const o3 = orient2D(cx, cy, ax, ay, px, py)
  const eps = 1e-11
  return (o1 >= -eps && o2 >= -eps && o3 >= -eps) || (o1 <= eps && o2 <= eps && o3 <= eps)
}

function coplanarTriTri2D(
  p0x: number, p0y: number, p1x: number, p1y: number, p2x: number, p2y: number,
  q0x: number, q0y: number, q1x: number, q1y: number, q2x: number, q2y: number,
): boolean {
  if (segsIntersect2D(p0x, p0y, p1x, p1y, q0x, q0y, q1x, q1y)) return true
  if (segsIntersect2D(p0x, p0y, p1x, p1y, q1x, q1y, q2x, q2y)) return true
  if (segsIntersect2D(p0x, p0y, p1x, p1y, q2x, q2y, q0x, q0y)) return true
  if (segsIntersect2D(p1x, p1y, p2x, p2y, q0x, q0y, q1x, q1y)) return true
  if (segsIntersect2D(p1x, p1y, p2x, p2y, q1x, q1y, q2x, q2y)) return true
  if (segsIntersect2D(p1x, p1y, p2x, p2y, q2x, q2y, q0x, q0y)) return true
  if (segsIntersect2D(p2x, p2y, p0x, p0y, q0x, q0y, q1x, q1y)) return true
  if (segsIntersect2D(p2x, p2y, p0x, p0y, q1x, q1y, q2x, q2y)) return true
  if (segsIntersect2D(p2x, p2y, p0x, p0y, q2x, q2y, q0x, q0y)) return true
  return (
    pointInTri2D(p0x, p0y, q0x, q0y, q1x, q1y, q2x, q2y) ||
    pointInTri2D(q0x, q0y, p0x, p0y, p1x, p1y, p2x, p2y)
  )
}

function segTriIntersect(
  s0x: number, s0y: number, s0z: number, s1x: number, s1y: number, s1z: number,
  t0x: number, t0y: number, t0z: number, t1x: number, t1y: number, t1z: number, t2x: number, t2y: number, t2z: number,
): boolean {
  const dx = s1x - s0x, dy = s1y - s0y, dz = s1z - s0z
  const e1x = t1x - t0x, e1y = t1y - t0y, e1z = t1z - t0z
  const e2x = t2x - t0x, e2y = t2y - t0y, e2z = t2z - t0z
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
  const det = e1x * px + e1y * py + e1z * pz
  if (Math.abs(det) < 1e-12) return false
  const inv = 1 / det
  const tx = s0x - t0x, ty = s0y - t0y, tz = s0z - t0z
  const u = (tx * px + ty * py + tz * pz) * inv
  if (u < -1e-9 || u > 1 + 1e-9) return false
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x
  const v = (dx * qx + dy * qy + dz * qz) * inv
  if (v < -1e-9 || u + v > 1 + 1e-9) return false
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv
  return t >= -1e-9 && t <= 1 + 1e-9
}

function mollerInterval(
  v0: number, v1: number, v2: number,
  s0: number, s1: number, s2: number,
  eps: number,
): [number, number] {
  const z0 = Math.abs(s0) <= eps ? 0 : s0
  const z1 = Math.abs(s1) <= eps ? 0 : s1
  const z2 = Math.abs(s2) <= eps ? 0 : s2
  let lo = Infinity, hi = -Infinity
  const push = (v: number) => {
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  if (z0 === 0) push(v0)
  if (z1 === 0) push(v1)
  if (z2 === 0) push(v2)
  if (z0 * z1 < 0) push(v0 + (v1 - v0) * (z0 / (z0 - z1)))
  if (z1 * z2 < 0) push(v1 + (v2 - v1) * (z1 / (z1 - z2)))
  if (z2 * z0 < 0) push(v2 + (v0 - v2) * (z2 / (z2 - z0)))
  return [lo, hi]
}

function mollerTriTri(
  p: Float32Array,
  a0: number, a1: number, a2: number,
  b0: number, b1: number, b2: number,
): boolean {
  const i0 = a0 * 3, i1 = a1 * 3, i2 = a2 * 3
  const j0 = b0 * 3, j1 = b1 * 3, j2 = b2 * 3
  const p0x = p[i0], p0y = p[i0 + 1], p0z = p[i0 + 2]
  const p1x = p[i1], p1y = p[i1 + 1], p1z = p[i1 + 2]
  const p2x = p[i2], p2y = p[i2 + 1], p2z = p[i2 + 2]
  const q0x = p[j0], q0y = p[j0 + 1], q0z = p[j0 + 2]
  const q1x = p[j1], q1y = p[j1 + 1], q1z = p[j1 + 2]
  const q2x = p[j2], q2y = p[j2 + 1], q2z = p[j2 + 2]

  const f1x = q1x - q0x, f1y = q1y - q0y, f1z = q1z - q0z
  const f2x = q2x - q0x, f2y = q2y - q0y, f2z = q2z - q0z
  let n2x = f1y * f2z - f1z * f2y, n2y = f1z * f2x - f1x * f2z, n2z = f1x * f2y - f1y * f2x
  const n2Len = Math.hypot(n2x, n2y, n2z)
  if (n2Len === 0) return false
  n2x /= n2Len; n2y /= n2Len; n2z /= n2Len
  const d2 = -(n2x * q0x + n2y * q0y + n2z * q0z)

  const dp0 = n2x * p0x + n2y * p0y + n2z * p0z + d2
  const dp1 = n2x * p1x + n2y * p1y + n2z * p1z + d2
  const dp2 = n2x * p2x + n2y * p2y + n2z * p2z + d2
  const eps = 1e-11
  if ((dp0 > eps && dp1 > eps && dp2 > eps) || (dp0 < -eps && dp1 < -eps && dp2 < -eps)) return false

  const e1x = p1x - p0x, e1y = p1y - p0y, e1z = p1z - p0z
  const e2x = p2x - p0x, e2y = p2y - p0y, e2z = p2z - p0z
  let n1x = e1y * e2z - e1z * e2y, n1y = e1z * e2x - e1x * e2z, n1z = e1x * e2y - e1y * e2x
  const n1Len = Math.hypot(n1x, n1y, n1z)
  if (n1Len === 0) return false
  n1x /= n1Len; n1y /= n1Len; n1z /= n1Len
  const d1 = -(n1x * p0x + n1y * p0y + n1z * p0z)

  const dq0 = n1x * q0x + n1y * q0y + n1z * q0z + d1
  const dq1 = n1x * q1x + n1y * q1y + n1z * q1z + d1
  const dq2 = n1x * q2x + n1y * q2y + n1z * q2z + d1
  if ((dq0 > eps && dq1 > eps && dq2 > eps) || (dq0 < -eps && dq1 < -eps && dq2 < -eps)) return false

  const dx = n1y * n2z - n1z * n2y
  const dy = n1z * n2x - n1x * n2z
  const dz = n1x * n2y - n1y * n2x
  const dLen = Math.hypot(dx, dy, dz)

  if (dLen < 1e-5 || (Math.abs(dp0) <= eps && Math.abs(dp1) <= eps && Math.abs(dp2) <= eps)) {
    const slab = 1e-6
    if ((dp0 > slab && dp1 > slab && dp2 > slab) || (dp0 < -slab && dp1 < -slab && dp2 < -slab)) return false
    if ((dq0 > slab && dq1 > slab && dq2 > slab) || (dq0 < -slab && dq1 < -slab && dq2 < -slab)) return false
    const ax = Math.abs(n2x), ay = Math.abs(n2y), az = Math.abs(n2z)
    if (ax >= ay && ax >= az) return coplanarTriTri2D(p0y, p0z, p1y, p1z, p2y, p2z, q0y, q0z, q1y, q1z, q2y, q2z)
    if (ay >= ax && ay >= az) return coplanarTriTri2D(p0x, p0z, p1x, p1z, p2x, p2z, q0x, q0z, q1x, q1z, q2x, q2z)
    return coplanarTriTri2D(p0x, p0y, p1x, p1y, p2x, p2y, q0x, q0y, q1x, q1y, q2x, q2y)
  }

  const adx = Math.abs(dx), ady = Math.abs(dy), adz = Math.abs(dz)
  const vp0 = adx >= ady && adx >= adz ? p0x : ady >= adz ? p0y : p0z
  const vp1 = adx >= ady && adx >= adz ? p1x : ady >= adz ? p1y : p1z
  const vp2 = adx >= ady && adx >= adz ? p2x : ady >= adz ? p2y : p2z
  const vq0 = adx >= ady && adx >= adz ? q0x : ady >= adz ? q0y : q0z
  const vq1 = adx >= ady && adx >= adz ? q1x : ady >= adz ? q1y : q1z
  const vq2 = adx >= ady && adx >= adz ? q2x : ady >= adz ? q2y : q2z

  const [t1Lo, t1Hi] = mollerInterval(vp0, vp1, vp2, dp0, dp1, dp2, eps)
  const [t2Lo, t2Hi] = mollerInterval(vq0, vq1, vq2, dq0, dq1, dq2, eps)
  return t1Hi >= t2Lo - eps && t2Hi >= t1Lo - eps
}

function segSegDistSq(
  p0x: number, p0y: number, p0z: number, p1x: number, p1y: number, p1z: number,
  q0x: number, q0y: number, q0z: number, q1x: number, q1y: number, q1z: number,
): number {
  const ux = p1x - p0x, uy = p1y - p0y, uz = p1z - p0z
  const vx = q1x - q0x, vy = q1y - q0y, vz = q1z - q0z
  const wx = p0x - q0x, wy = p0y - q0y, wz = p0z - q0z
  const a = ux * ux + uy * uy + uz * uz
  const b = ux * vx + uy * vy + uz * vz
  const c = vx * vx + vy * vy + vz * vz
  const d = ux * wx + uy * wy + uz * wz
  const e = vx * wx + vy * wy + vz * wz
  const D = a * c - b * b
  const SMALL = 1e-12
  let sN = 0, sD = D, tN = 0, tD = D
  if (D < SMALL) {
    sN = 0
    sD = 1
    tN = e
    tD = c
  } else {
    sN = b * e - c * d
    tN = a * e - b * d
    if (sN < 0) {
      sN = 0
      tN = e
      tD = c
    } else if (sN > sD) {
      sN = sD
      tN = e + b
      tD = c
    }
  }
  if (tN < 0) {
    tN = 0
    if (-d < 0) sN = 0
    else if (-d > a) sN = sD
    else { sN = -d; sD = a }
  } else if (tN > tD) {
    tN = tD
    if (-d + b < 0) sN = 0
    else if (-d + b > a) sN = sD
    else { sN = -d + b; sD = a }
  }
  const sc = Math.abs(sN) < SMALL ? 0 : sN / sD
  const tc = Math.abs(tN) < SMALL ? 0 : tN / tD
  const dx = wx + sc * ux - tc * vx
  const dy = wy + sc * uy - tc * vy
  const dz = wz + sc * uz - tc * vz
  return dx * dx + dy * dy + dz * dz
}

export function detectMeshSelfIntersection(
  net: { positions: Float32Array; faces: Uint32Array; loops?: Uint32Array[]; radius?: number },
  tube?: { vertices?: Float32Array; sides?: number; radius?: number; loops?: Uint32Array[] },
): SelfIntersectionReport {
  const p = net.positions
  const f = net.faces
  const F = Math.floor(f.length / 3)
  const V = Math.floor(p.length / 3)

  for (let i = 0; i < p.length; i++) {
    if (!Number.isFinite(p[i])) {
      return {
        ok: false,
        surfaceHits: 0,
        adjacentHits: 0,
        tubeClearanceViolations: 0,
        minTubeClearance: 0,
        reason: 'Non-finite surface coordinate',
      }
    }
  }
  if (tube?.vertices) {
    for (let i = 0; i < tube.vertices.length; i++) {
      if (!Number.isFinite(tube.vertices[i])) {
        return {
          ok: false,
          surfaceHits: 0,
          adjacentHits: 0,
          tubeClearanceViolations: 0,
          minTubeClearance: 0,
          reason: 'Non-finite tube coordinate',
        }
      }
    }
  }

  let surfaceHits = 0
  let adjacentHits = 0
  if (F > 0 && V >= 3) {
    const aabb = new Float32Array(F * 6)
    let sumExtent = 0
    for (let fi = 0; fi < F; fi++) {
      const o = fi * 3
      const a = f[o] * 3, b = f[o + 1] * 3, c = f[o + 2] * 3
      const minX = Math.min(p[a], p[b], p[c]), maxX = Math.max(p[a], p[b], p[c])
      const minY = Math.min(p[a + 1], p[b + 1], p[c + 1]), maxY = Math.max(p[a + 1], p[b + 1], p[c + 1])
      const minZ = Math.min(p[a + 2], p[b + 2], p[c + 2]), maxZ = Math.max(p[a + 2], p[b + 2], p[c + 2])
      const bo = fi * 6
      aabb[bo] = minX; aabb[bo + 1] = maxX
      aabb[bo + 2] = minY; aabb[bo + 3] = maxY
      aabb[bo + 4] = minZ; aabb[bo + 5] = maxZ
      sumExtent += Math.max(maxX - minX, maxY - minY, maxZ - minZ)
    }

    const cell = Math.max(0.06, Math.min(0.45, (sumExtent / Math.max(1, F)) * 2.0))
    const invCell = 1 / cell
    const grid = new Map<number, number[]>()
    const oversized: number[] = []
    for (let fi = 0; fi < F; fi++) {
      const bo = fi * 6
      const ix0 = Math.floor(aabb[bo] * invCell), ix1 = Math.floor(aabb[bo + 1] * invCell)
      const iy0 = Math.floor(aabb[bo + 2] * invCell), iy1 = Math.floor(aabb[bo + 3] * invCell)
      const iz0 = Math.floor(aabb[bo + 4] * invCell), iz1 = Math.floor(aabb[bo + 5] * invCell)
      if ((ix1 - ix0 + 1) * (iy1 - iy0 + 1) * (iz1 - iz0 + 1) > 125) {
        oversized.push(fi)
        continue
      }
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iy = iy0; iy <= iy1; iy++) {
          for (let iz = iz0; iz <= iz1; iz++) {
            const hk = (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0
            let bucket = grid.get(hk)
            if (!bucket) { bucket = []; grid.set(hk, bucket) }
            bucket.push(fi)
          }
        }
      }
    }

    const checked = new Uint32Array(F)
    let stamp = 1
    const pairSeen = new Set<number>()
    const testPair = (fi: number, fj: number) => {
      const lo = fi < fj ? fi : fj
      const hi = fi < fj ? fj : fi
      const key = lo * F + hi
      if (pairSeen.has(key)) return
      pairSeen.add(key)

      const bo1 = lo * 6, bo2 = hi * 6
      if (
        aabb[bo1 + 1] < aabb[bo2] || aabb[bo1] > aabb[bo2 + 1] ||
        aabb[bo1 + 3] < aabb[bo2 + 2] || aabb[bo1 + 2] > aabb[bo2 + 3] ||
        aabb[bo1 + 5] < aabb[bo2 + 4] || aabb[bo1 + 4] > aabb[bo2 + 5]
      ) return

      const o1 = lo * 3, o2 = hi * 3
      const a0 = f[o1], a1 = f[o1 + 1], a2 = f[o1 + 2]
      const b0 = f[o2], b1 = f[o2 + 1], b2 = f[o2 + 2]
      let shared = 0, sa = -1
      if (a0 === b0 || a0 === b1 || a0 === b2) { shared++; sa = a0 }
      if (a1 === b0 || a1 === b1 || a1 === b2) { shared++; sa = a1 }
      if (a2 === b0 || a2 === b1 || a2 === b2) { shared++; sa = a2 }
      if (shared >= 2) return
      if (shared === 1) {
        const [pA, pB] = a0 === sa ? [a1, a2] : a1 === sa ? [a0, a2] : [a0, a1]
        const [qA, qB] = b0 === sa ? [b1, b2] : b1 === sa ? [b0, b2] : [b0, b1]
        const hit1 = segTriIntersect(
          p[pA * 3], p[pA * 3 + 1], p[pA * 3 + 2],
          p[pB * 3], p[pB * 3 + 1], p[pB * 3 + 2],
          p[b0 * 3], p[b0 * 3 + 1], p[b0 * 3 + 2],
          p[b1 * 3], p[b1 * 3 + 1], p[b1 * 3 + 2],
          p[b2 * 3], p[b2 * 3 + 1], p[b2 * 3 + 2],
        )
        const hit2 = segTriIntersect(
          p[qA * 3], p[qA * 3 + 1], p[qA * 3 + 2],
          p[qB * 3], p[qB * 3 + 1], p[qB * 3 + 2],
          p[a0 * 3], p[a0 * 3 + 1], p[a0 * 3 + 2],
          p[a1 * 3], p[a1 * 3 + 1], p[a1 * 3 + 2],
          p[a2 * 3], p[a2 * 3 + 1], p[a2 * 3 + 2],
        )
        if (hit1 || hit2) adjacentHits++
        return
      }
      if (mollerTriTri(p, a0, a1, a2, b0, b1, b2)) surfaceHits++
    }

    for (const bucket of grid.values()) {
      for (let u = 0; u < bucket.length; u++) {
        const fi = bucket[u]
        for (let v = u + 1; v < bucket.length; v++) {
          const fj = bucket[v]
          if (fi !== fj) testPair(fi, fj)
        }
      }
    }
    for (const fi of oversized) {
      stamp++
      checked[fi] = stamp
      for (let fj = 0; fj < F; fj++) {
        if (checked[fj] === stamp) continue
        checked[fj] = stamp
        testPair(fi, fj)
      }
    }
  }

  // Boundary tube centerline clearance check (>= 2 * tubeRadius for non-local boundary segments)
  let tubeClearanceViolations = 0
  let minTubeClearance = Infinity
  const loops = net.loops ?? tube?.loops
  const tubeRadius = net.radius ?? tube?.radius ?? 0
  if (loops && loops.length > 0 && tubeRadius > 0) {
    const minReq = 2 * tubeRadius * 0.96
    const minReq2 = minReq * minReq
    const localArcSkip = Math.max(4.0 * tubeRadius, 0.12)
    type Seg = { l: number; s: number; loopSegCount: number; a: number; b: number; arc: number; halfLen: number; loopLen: number; minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }
    const segs: Seg[] = []
    for (let l = 0; l < loops.length; l++) {
      const loop = loops[l]
      const L = loop.length
      if (L < 3) continue
      const cum = new Float64Array(L + 1)
      for (let k = 0; k < L; k++) {
        const a3 = loop[k] * 3, b3 = loop[(k + 1) % L] * 3
        cum[k + 1] = cum[k] + Math.hypot(p[b3] - p[a3], p[b3 + 1] - p[a3 + 1], p[b3 + 2] - p[a3 + 2])
      }
      const totalArc = cum[L]
      for (let k = 0; k < L; k++) {
        const a = loop[k], b = loop[(k + 1) % L]
        const a3 = a * 3, b3 = b * 3
        const segLen = cum[k + 1] - cum[k]
        segs.push({
          l,
          s: k,
          loopSegCount: L,
          a,
          b,
          arc: 0.5 * (cum[k] + cum[k + 1]),
          halfLen: 0.5 * segLen,
          loopLen: totalArc,
          minX: Math.min(p[a3], p[b3]),
          maxX: Math.max(p[a3], p[b3]),
          minY: Math.min(p[a3 + 1], p[b3 + 1]),
          maxY: Math.max(p[a3 + 1], p[b3 + 1]),
          minZ: Math.min(p[a3 + 2], p[b3 + 2]),
          maxZ: Math.max(p[a3 + 2], p[b3 + 2]),
        })
      }
    }
    const pad = Math.max(minReq, 0.05)
    for (let i = 0; i < segs.length; i++) {
      const s1 = segs[i]
      const a3 = s1.a * 3, b3 = s1.b * 3
      for (let j = i + 1; j < segs.length; j++) {
        const s2 = segs[j]
        if (s1.l === s2.l) {
          const hop = Math.min(Math.abs(s2.s - s1.s), s1.loopSegCount - Math.abs(s2.s - s1.s))
          if (hop <= 2) continue
          const da = Math.abs(s2.arc - s1.arc)
          const arcDist = Math.min(da, s1.loopLen - da) - (s1.halfLen + s2.halfLen)
          if (arcDist < localArcSkip) continue
        }
        if (
          s1.maxX + pad < s2.minX || s1.minX - pad > s2.maxX ||
          s1.maxY + pad < s2.minY || s1.minY - pad > s2.maxY ||
          s1.maxZ + pad < s2.minZ || s1.minZ - pad > s2.maxZ
        ) continue
        const c3 = s2.a * 3, d3 = s2.b * 3
        const d2 = segSegDistSq(
          p[a3], p[a3 + 1], p[a3 + 2], p[b3], p[b3 + 1], p[b3 + 2],
          p[c3], p[c3 + 1], p[c3 + 2], p[d3], p[d3 + 1], p[d3 + 2],
        )
        const d = Math.sqrt(d2)
        if (d < minTubeClearance) minTubeClearance = d
        if (d2 < minReq2) tubeClearanceViolations++
      }
    }
  }

  const ok = surfaceHits === 0 && adjacentHits === 0 && tubeClearanceViolations === 0
  return {
    ok,
    surfaceHits,
    adjacentHits,
    tubeClearanceViolations,
    minTubeClearance,
    reason: ok ? undefined : `hits(surf=${surfaceHits}, adj=${adjacentHits}, tube=${tubeClearanceViolations})`,
  }
}

function estimateBaseFaces(s: Surface, q: number, rings: number): number {
  const { cols, stepMul } = computeDimsForQuality(q, false)
  const m = s.bands.length
  const incident = new Int32Array(s.n)
  for (let k = 0; k < m; k++) {
    incident[s.bands[k].i - 1]++
    incident[s.bands[k].j - 1]++
  }
  let fTotal = 0
  for (let d = 0; d < s.n; d++) {
    const cnt = incident[d]
    let ringLen = cnt ? cnt * (cols + 1) : 24 * q
    if (cnt) {
      const fSteps = Math.max(3, 2 * q + 2)
      ringLen += cnt * Math.max(2, Math.ceil((32 * q) / Math.max(cnt, 1)) + 2 * fSteps)
    }
    fTotal += (2 * rings - 1) * ringLen
  }
  for (let k = 0; k < m; k++) {
    const { i, j, twist } = s.bands[k]
    fTotal += 2 * cols * (stepMul * Math.abs(twist) + 2 * (j - i - 1))
  }
  return fTotal
}

function mixShape(a: Shape, b: Shape, t: number, layout: Shape['layout'], res: number, ref: number): Shape {
  const s = smoother(t)
  const mix = (x: number, y: number) => x + (y - x) * s
  return {
    layout,
    width: mix(a.width, b.width),
    height: mix(a.height, b.height),
    bow: mix(a.bow, b.bow),
    taper: mix(a.taper, b.taper),
    resolution: res,
    smooth: Math.round(mix(a.smooth, b.smooth)),
    refine: ref,
    repulsion: mix(a.repulsion, b.repulsion),
  }
}

function computeMidAndRadius(positions: Float32Array, tubeRadius: number): { mid: [number, number, number]; boundingRadius: number } {
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2]
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }
  const midX = 0.5 * (minX + maxX), midY = 0.5 * (minY + maxY), midZ = 0.5 * (minZ + maxZ)
  let sq = 0
  for (let i = 0; i < positions.length; i += 3) {
    const dx = positions[i] - midX, dy = positions[i + 1] - midY, dz = positions[i + 2] - midZ
    const d2 = dx * dx + dy * dy + dz * dz
    if (d2 > sq) sq = d2
  }
  return { mid: [midX, midY, midZ], boundingRadius: Math.sqrt(sq) + tubeRadius * 1.4 }
}

export function buildLayoutMorph(
  s: Surface,
  fromShapeOrPose: Shape | MorphPose,
  toShape: Shape,
): LayoutMorphData {
  const isPose = 'params' in fromShapeOrPose
  const fromShape: Shape = isPose
    ? { ...fromShapeOrPose.shape, layout: normalizeLayout(fromShapeOrPose.shape.layout as string) }
    : { ...fromShapeOrPose, layout: normalizeLayout(fromShapeOrPose.layout as string) }
  const normTo: Shape = { ...toShape, layout: normalizeLayout(toShape.layout as string) }
  const fromParams = isPose ? fromShapeOrPose.params : layoutToHomotopyParams(fromShape.layout)
  const toParams = layoutToHomotopyParams(normTo.layout)

  const fromDomed = fromParams.domedClear >= 0.5
  const toDomed = toParams.domedClear >= 0.5
  let q = Math.min(fromShape.resolution, normTo.resolution)
  if (!Number.isInteger(q) || q < 1) q = defaults.resolution

  let maxRings = Math.max(
    computeDimsForQuality(q, fromDomed).rings,
    computeDimsForQuality(q, toDomed).rings,
    isPose ? fromShapeOrPose.rings : 0,
  )
  let baseFaces = estimateBaseFaces(s, q, maxRings)
  while (q > 1 && baseFaces > maxFaces) {
    q--
    maxRings = Math.max(
      computeDimsForQuality(q, fromDomed).rings,
      computeDimsForQuality(q, toDomed).rings,
      isPose ? fromShapeOrPose.rings : 0,
    )
    baseFaces = estimateBaseFaces(s, q, maxRings)
  }

  const morphRefine = baseFaces * 4 <= 80_000 ? Math.min(normTo.refine, 1) : 0
  while (q > 1 && baseFaces * 4 ** morphRefine > maxFaces) {
    q--
    maxRings = Math.max(
      computeDimsForQuality(q, fromDomed).rings,
      computeDimsForQuality(q, toDomed).rings,
      isPose ? fromShapeOrPose.rings : 0,
    )
    baseFaces = estimateBaseFaces(s, q, maxRings)
  }

  const K = MORPH_SEGMENTS
  const keyframeCount = K + 1
  const times = new Float32Array(keyframeCount)
  const poses: MorphPose[] = new Array(keyframeCount)
  const kfShapes: Shape[] = new Array(keyframeCount)
  const kfParamsList: HomotopyParams[] = new Array(keyframeCount)

  for (let k = 0; k < keyframeCount; k++) {
    const t = k / K
    times[k] = t
    const layoutHint = t < 0.5 ? fromShape.layout : normTo.layout
    const kfShape = mixShape(fromShape, normTo, t, layoutHint, q, morphRefine)
    const kfParams = interpolateHomotopyParams(fromParams, toParams, t)
    kfShapes[k] = kfShape
    kfParamsList[k] = kfParams
    poses[k] = { params: kfParams, shape: kfShape, rings: maxRings }
  }

  // Light pre-pass to unify diskSteps and canonical bandDiags across all keyframes
  let unifiedDiskSteps: number[][] | undefined
  let canonicalBandDiags: Uint8Array[] | undefined
  for (let k = 0; k < keyframeCount; k++) {
    const meta: { diskSteps?: number[][]; bandDiags?: Uint8Array[] } = {}
    buildFrame(s, kfShapes[k], kfParamsList[k], {
      q,
      rings: maxRings,
      refineRounds: 0,
      relaxCycles: 0,
      outMeta: meta,
    })
    if (meta.diskSteps) {
      if (!unifiedDiskSteps) {
        unifiedDiskSteps = meta.diskSteps.map((row) => row.slice())
      } else {
        for (let d = 0; d < meta.diskSteps.length; d++) {
          for (let l = 0; l < meta.diskSteps[d].length; l++) {
            if (meta.diskSteps[d][l] > unifiedDiskSteps[d][l]) {
              unifiedDiskSteps[d][l] = meta.diskSteps[d][l]
            }
          }
        }
      }
    }
    if (k === 0 && meta.bandDiags) {
      canonicalBandDiags = meta.bandDiags
    }
  }

  // Build fixed-connectivity 3D models for all K+1 keyframes with connectivity-preserving collision barrier
  const models: Model[] = new Array(keyframeCount)
  for (let k = 0; k < keyframeCount; k++) {
    const isPlanarEndpoint =
      (k === 0 && !isPose && fromShape.layout === 'Disk-band') ||
      (k === K && normTo.layout === 'Disk-band')
    let m = buildFrame(s, kfShapes[k], kfParamsList[k], {
      q,
      rings: maxRings,
      diskSteps: unifiedDiskSteps,
      bandDiags: canonicalBandDiags,
      planarDisks: isPlanarEndpoint,
      refineRounds: morphRefine,
    })
    // Connectivity-preserving collision repair for extreme slider combinations
    if (s.bands.length > 0) {
      let rep = detectMeshSelfIntersection(m)
      if (!rep.ok) {
        const boosts = [0.14, 0.28]
        for (const archBoost of boosts) {
          m = buildFrame(s, kfShapes[k], kfParamsList[k], {
            q,
            rings: maxRings,
            diskSteps: unifiedDiskSteps,
            bandDiags: canonicalBandDiags,
            planarDisks: false,
            archBoost,
            relaxPush: Math.max(kfShapes[k].repulsion, 1.8),
            relaxCycles: Math.max(kfShapes[k].smooth, 5),
            refineRounds: morphRefine,
          })
          rep = detectMeshSelfIntersection(m)
          if (rep.ok) break
        }
      }
    }
    models[k] = m
  }

  // Unify boundary upsampling subdivisions across all keyframes so tube topology is 100% invariant
  let rawCount = 0
  for (let l = 0; l < models[0].loops.length; l++) rawCount += models[0].loops[l].length
  let unifiedSegSubs = computeSegSubs(models[0])
  for (let k = 1; k < keyframeCount; k++) {
    const subsK = computeSegSubs(models[k])
    for (let l = 0; l < unifiedSegSubs.length; l++) {
      const target = unifiedSegSubs[l]
      const src = subsK[l]
      for (let i = 0; i < target.length; i++) {
        if (src[i] > target[i]) target[i] = src[i]
      }
    }
  }
  unifiedSegSubs = capSegSubs(unifiedSegSubs, rawCount)

  // Generate unified-topology render buffers; skip AO/field on interior keyframes for speed
  const keyframes: MorphKeyframe[] = new Array(keyframeCount)
  let baseGeom!: Geometry
  let toGeom!: Geometry
  for (let k = 0; k < keyframeCount; k++) {
    const isEndpoint = k === 0 || k === K
    const g = buffers(models[k], { segSubs: unifiedSegSubs, skipAoField: !isEndpoint })
    if (k === 0) baseGeom = g
    if (k === K) toGeom = g
    const { mid, boundingRadius } = computeMidAndRadius(g.positions, g.radius)
    keyframes[k] = {
      positions: g.positions,
      normals: g.normals,
      tubeVertices: g.tube.vertices,
      tubeNormals: g.tube.normals,
      mid,
      boundingRadius,
    }
  }

  let finalRefined: Geometry | undefined
  if (normTo.refine > morphRefine) {
    finalRefined = buffers(build(s, normTo))
  }

  return {
    keyframeCount,
    times,
    keyframes,
    poses,
    base: baseGeom,
    toAo: toGeom.ao,
    toField: toGeom.field,
    toTubeAo: toGeom.tube.ao,
    toTubeField: toGeom.tube.field,
    fromShape,
    toShape: normTo,
    morphRefine,
    finalRefined,
    surfaceInfo: baseGeom.surfaceInfo,
  }
}

export function extractMorphPose(morph: LayoutMorphData, t: number): MorphPose {
  const clamped = clamp01(Number.isFinite(t) ? t : 0)
  const first = morph.poses[0]
  const last = morph.poses[morph.poses.length - 1]
  const params = interpolateHomotopyParams(first.params, last.params, clamped)
  const shape = mixShape(
    first.shape,
    last.shape,
    clamped,
    clamped < 0.5 ? first.shape.layout : last.shape.layout,
    morph.base.quality,
    morph.toShape.refine,
  )
  return { params, shape, rings: first.rings }
}

function pchipSegment(
  y0: Float32Array | null,
  y1: Float32Array,
  y2: Float32Array,
  y3: Float32Array | null,
  u: number,
  out: Float32Array,
  normalizeVec3: boolean,
): void {
  const u2 = u * u
  const om = 1 - u
  const om2 = om * om
  const h00 = om2 * (1 + 2 * u)
  const h10 = u * om2
  const h01 = u2 * (3 - 2 * u)
  const h11 = -u2 * om
  const len = Math.min(y1.length, y2.length, out.length)

  if (y0 !== null && y3 !== null) {
    for (let i = 0; i < len; i++) {
      const a = y1[i], b = y2[i]
      const dPrev = a - y0[i]
      const dCurr = b - a
      const dNext = y3[i] - b
      const m1 = dPrev * dCurr > 0 ? (2 * dPrev * dCurr) / (dPrev + dCurr) : 0
      const m2 = dCurr * dNext > 0 ? (2 * dCurr * dNext) / (dCurr + dNext) : 0
      out[i] = h00 * a + h10 * m1 + h01 * b + h11 * m2
    }
  } else if (y0 === null && y3 !== null) {
    for (let i = 0; i < len; i++) {
      const a = y1[i], b = y2[i]
      const dCurr = b - a
      const dNext = y3[i] - b
      let m1 = 1.5 * dCurr - 0.5 * dNext
      if (m1 * dCurr <= 0) m1 = 0
      else if (Math.abs(m1) > 2 * Math.abs(dCurr)) m1 = 2 * dCurr
      const m2 = dCurr * dNext > 0 ? (2 * dCurr * dNext) / (dCurr + dNext) : 0
      out[i] = h00 * a + h10 * m1 + h01 * b + h11 * m2
    }
  } else if (y0 !== null && y3 === null) {
    for (let i = 0; i < len; i++) {
      const a = y1[i], b = y2[i]
      const dPrev = a - y0[i]
      const dCurr = b - a
      const m1 = dPrev * dCurr > 0 ? (2 * dPrev * dCurr) / (dPrev + dCurr) : 0
      let m2 = 1.5 * dCurr - 0.5 * dPrev
      if (m2 * dCurr <= 0) m2 = 0
      else if (Math.abs(m2) > 2 * Math.abs(dCurr)) m2 = 2 * dCurr
      out[i] = h00 * a + h10 * m1 + h01 * b + h11 * m2
    }
  } else {
    for (let i = 0; i < len; i++) {
      out[i] = y1[i] + (y2[i] - y1[i]) * u
    }
  }

  if (normalizeVec3) {
    for (let i = 0; i + 2 < len; i += 3) {
      const nx = out[i], ny = out[i + 1], nz = out[i + 2]
      const l = Math.hypot(nx, ny, nz)
      if (l > 1e-12) {
        const inv = 1 / l
        out[i] = nx * inv
        out[i + 1] = ny * inv
        out[i + 2] = nz * inv
      } else {
        out[i] = 0; out[i + 1] = 0; out[i + 2] = 1
      }
    }
  }
}

export function sampleMorphFrame(
  morph: LayoutMorphData,
  t: number,
  outPos: Float32Array,
  outNorm: Float32Array,
  outTubePos: Float32Array,
  outTubeNorm: Float32Array,
): { mid: [number, number, number]; boundingRadius: number } {
  const kfs = morph.keyframes
  const K = kfs.length - 1
  if (K <= 0 || t <= 0) {
    const f0 = kfs[0]
    outPos.set(f0.positions)
    outNorm.set(f0.normals)
    outTubePos.set(f0.tubeVertices)
    outTubeNorm.set(f0.tubeNormals)
    return { mid: [f0.mid[0], f0.mid[1], f0.mid[2]], boundingRadius: f0.boundingRadius }
  }
  if (t >= 1) {
    const fK = kfs[K]
    outPos.set(fK.positions)
    outNorm.set(fK.normals)
    outTubePos.set(fK.tubeVertices)
    outTubeNorm.set(fK.tubeNormals)
    return { mid: [fK.mid[0], fK.mid[1], fK.mid[2]], boundingRadius: fK.boundingRadius }
  }

  const scaled = t * K
  const idx = Math.min(K - 1, Math.floor(scaled))
  const u = scaled - idx
  const kf0 = idx > 0 ? kfs[idx - 1] : null
  const kf1 = kfs[idx]
  const kf2 = kfs[idx + 1]
  const kf3 = idx + 2 <= K ? kfs[idx + 2] : null

  pchipSegment(kf0?.positions ?? null, kf1.positions, kf2.positions, kf3?.positions ?? null, u, outPos, false)
  pchipSegment(kf0?.normals ?? null, kf1.normals, kf2.normals, kf3?.normals ?? null, u, outNorm, true)
  pchipSegment(kf0?.tubeVertices ?? null, kf1.tubeVertices, kf2.tubeVertices, kf3?.tubeVertices ?? null, u, outTubePos, false)
  pchipSegment(kf0?.tubeNormals ?? null, kf1.tubeNormals, kf2.tubeNormals, kf3?.tubeNormals ?? null, u, outTubeNorm, true)

  return {
    mid: [
      kf1.mid[0] + (kf2.mid[0] - kf1.mid[0]) * u,
      kf1.mid[1] + (kf2.mid[1] - kf1.mid[1]) * u,
      kf1.mid[2] + (kf2.mid[2] - kf1.mid[2]) * u,
    ],
    boundingRadius: kf1.boundingRadius + (kf2.boundingRadius - kf1.boundingRadius) * u,
  }
}
