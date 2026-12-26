import type { Ribbon } from './braid.ts'
import type { Geometry } from '../mesh/buffers.ts'

export type BraidEditDiff = {
  mode: 'local-diff' | 'global'
  changedBands: ReadonlySet<number>
  matchedCount: number
  totalBands: number
  reason?: string
}

export type DiffVertexWeights = {
  surfaceWeights: Float32Array
  tubeWeights: Float32Array
}

export const MAX_LOCAL_DIFF_BANDS = 512
export const MIN_LOCAL_DIFF_MATCH_RATIO = 0.45

function isValidBand(b: unknown): b is Ribbon {
  if (!b || typeof b !== 'object') return false
  const r = b as Ribbon
  return (
    Number.isInteger(r.i) &&
    Number.isInteger(r.j) &&
    Number.isInteger(r.twist) &&
    r.i >= 1 &&
    r.j > r.i &&
    r.twist !== 0
  )
}

function globalFallback(
  reason: string,
  totalBands = 0,
  matchedCount = 0,
  changedBands: ReadonlySet<number> = new Set(),
): BraidEditDiff {
  return { mode: 'global', changedBands, matchedCount, totalBands, reason }
}

export function computeBraidEditDiff(
  prev: { n: number; bands: readonly Ribbon[] } | null | undefined,
  next: { n: number; bands: readonly Ribbon[] } | null | undefined,
  reduced: boolean,
): BraidEditDiff {
  if (!prev || !next || !Array.isArray(prev.bands) || !Array.isArray(next.bands)) {
    return globalFallback('missing-surface')
  }
  const mPrev = prev.bands.length
  const mNext = next.bands.length
  if (reduced) {
    return globalFallback('reduced-surface', mNext)
  }
  if (
    !Number.isInteger(prev.n) ||
    !Number.isInteger(next.n) ||
    prev.n < 1 ||
    next.n < 1 ||
    prev.n !== next.n
  ) {
    return globalFallback('strand-count-mismatch', mNext)
  }
  if (mPrev !== mNext) {
    return globalFallback('band-count-changed', mNext)
  }
  if (mPrev === 0 || mNext === 0) {
    return globalFallback('empty-braid', mNext)
  }
  if (mPrev > MAX_LOCAL_DIFF_BANDS || mNext > MAX_LOCAL_DIFF_BANDS) {
    return globalFallback('exceeds-band-budget', mNext)
  }

  const changedBands = new Set<number>()
  let matchedCount = 0
  for (let k = 0; k < mPrev; k++) {
    const a = prev.bands[k]
    const b = next.bands[k]
    if (!isValidBand(a) || !isValidBand(b)) {
      return globalFallback('invalid-band', mNext)
    }
    if (a.i === b.i && a.j === b.j && a.twist === b.twist) {
      matchedCount++
    } else {
      changedBands.add(k)
    }
  }

  if (changedBands.size === 0) {
    return globalFallback('no-changed-bands', mNext, matchedCount, changedBands)
  }
  if (matchedCount === 0 || matchedCount / mPrev < MIN_LOCAL_DIFF_MATCH_RATIO) {
    return globalFallback('match-ratio-below-threshold', mNext, matchedCount, changedBands)
  }

  return {
    mode: 'local-diff',
    changedBands,
    matchedCount,
    totalBands: mNext,
  }
}

export function computeDiffVertexWeights(
  geom: Pick<Geometry, 'positions' | 'faces' | 'owner' | 'loops' | 'tube' | 'radius'>,
  changedBands: ReadonlySet<number>,
  totalBands: number,
): DiffVertexWeights {
  const positions = geom?.positions
  const faces = geom?.faces
  const owner = geom?.owner
  const loops = geom?.loops
  const tubeVerts = geom?.tube?.vertices
  const sides = geom?.tube?.sides ?? 0

  const vertCount = positions && positions.length >= 3 ? Math.floor(positions.length / 3) : 0
  const tubeVertCount = tubeVerts && tubeVerts.length >= 3 ? Math.floor(tubeVerts.length / 3) : 0
  const surfaceWeights = new Float32Array(vertCount)
  const tubeWeights = new Float32Array(tubeVertCount)

  if (
    vertCount === 0 ||
    !faces ||
    !owner ||
    !changedBands ||
    changedBands.size === 0 ||
    !Number.isFinite(totalBands) ||
    totalBands <= 0
  ) {
    return { surfaceWeights, tubeWeights }
  }

  const faceCount = Math.min(Math.floor(faces.length / 3), owner.length)
  if (faceCount <= 0) {
    return { surfaceWeights, tubeWeights }
  }

  const isChangedVert = new Uint8Array(vertCount)
  const isUnchangedBandVert = new Uint8Array(vertCount)
  const isDiskVert = new Uint8Array(vertCount)

  for (let fi = 0; fi < faceCount; fi++) {
    const tag = owner[fi]
    const fo = fi * 3
    const a = faces[fo]
    const b = faces[fo + 1]
    const c = faces[fo + 2]
    if (a >= vertCount || b >= vertCount || c >= vertCount) continue

    if (tag < 0) {
      isDiskVert[a] = 1
      isDiskVert[b] = 1
      isDiskVert[c] = 1
    } else if (changedBands.has(tag)) {
      isChangedVert[a] = 1
      isChangedVert[b] = 1
      isChangedVert[c] = 1
      surfaceWeights[a] = 1
      surfaceWeights[b] = 1
      surfaceWeights[c] = 1
    } else {
      isUnchangedBandVert[a] = 1
      isUnchangedBandVert[b] = 1
      isUnchangedBandVert[c] = 1
    }
  }

  // Collect changed-band port seam vertices (touching both a changed band and a disk)
  const portVerts: number[] = []
  const fallbackVerts: number[] = []
  for (let v = 0; v < vertCount; v++) {
    if (!isChangedVert[v]) continue
    const v3 = v * 3
    if (!Number.isFinite(positions[v3] + positions[v3 + 1] + positions[v3 + 2])) continue
    if (isDiskVert[v]) portVerts.push(v)
    else fallbackVerts.push(v)
  }

  const anchorVerts = portVerts.length > 0 ? portVerts : fallbackVerts
  if (anchorVerts.length > 0) {
    // Estimate band width from changed band port edge spans or fallback radius
    let maxSpan = 0
    for (let fi = 0; fi < faceCount; fi++) {
      const tag = owner[fi]
      if (tag < 0 || !changedBands.has(tag)) continue
      const fo = fi * 3
      const a = faces[fo], b = faces[fo + 1], c = faces[fo + 2]
      if (a >= vertCount || b >= vertCount || c >= vertCount) continue
      const pairs: [number, number][] = [[a, b], [b, c], [c, a]]
      for (const [u, v] of pairs) {
        if (isDiskVert[u] && isDiskVert[v]) {
          const u3 = u * 3, v3 = v * 3
          const d = Math.hypot(
            positions[u3] - positions[v3],
            positions[u3 + 1] - positions[v3 + 1],
            positions[u3 + 2] - positions[v3 + 2],
          )
          if (Number.isFinite(d) && d > maxSpan) maxSpan = d
        }
      }
    }
    const baseRadius = typeof geom.radius === 'number' && Number.isFinite(geom.radius) ? geom.radius : 0.03
    const bandWidth = Math.max(0.16, Math.min(0.85, maxSpan > 0 ? maxSpan * 2.2 : baseRadius * 6))
    const rFeather = Math.max(0.28, 1.8 * bandWidth)
    const rFeather2 = rFeather * rFeather

    // Build flat anchor coordinate array for fast inner loop; stride down if extreme
    const step = anchorVerts.length > 256 ? Math.ceil(anchorVerts.length / 256) : 1
    const anchorCount = Math.ceil(anchorVerts.length / step)
    const anchorXYZ = new Float32Array(anchorCount * 3)
    for (let idx = 0, ai = 0; idx < anchorVerts.length; idx += step, ai += 3) {
      const v3 = anchorVerts[idx] * 3
      anchorXYZ[ai] = positions[v3]
      anchorXYZ[ai + 1] = positions[v3 + 1]
      anchorXYZ[ai + 2] = positions[v3 + 2]
    }

    for (let v = 0; v < vertCount; v++) {
      if (!isDiskVert[v] || isChangedVert[v] || isUnchangedBandVert[v]) continue
      const v3 = v * 3
      const x = positions[v3], y = positions[v3 + 1], z = positions[v3 + 2]
      if (!Number.isFinite(x + y + z)) continue
      let minD2 = rFeather2
      for (let ai = 0; ai < anchorXYZ.length; ai += 3) {
        const dx = x - anchorXYZ[ai]
        const dy = y - anchorXYZ[ai + 1]
        const dz = z - anchorXYZ[ai + 2]
        const d2 = dx * dx + dy * dy + dz * dz
        if (d2 < minD2) minD2 = d2
      }
      if (minD2 < rFeather2) {
        const t = Math.sqrt(minD2) / rFeather
        const w = 1 - t * t * (3 - 2 * t)
        surfaceWeights[v] = w > 0 ? w : 0
      }
    }
  }

  // Ensure unchanged band vertices stay strictly 0.0 (unless also part of a changed band seam)
  for (let v = 0; v < vertCount; v++) {
    if (isUnchangedBandVert[v] && !isChangedVert[v]) {
      surfaceWeights[v] = 0
    }
  }

  // Map surface weights onto boundary tube rings via geom.loops
  if (tubeVertCount > 0 && sides >= 1 && Array.isArray(loops)) {
    let sampleOffset = 0
    for (let l = 0; l < loops.length; l++) {
      const loop = loops[l]
      if (!loop) continue
      for (let k = 0; k < loop.length; k++, sampleOffset++) {
        const v = loop[k]
        const w = v < vertCount ? surfaceWeights[v] : 0
        const base = sampleOffset * sides
        if (base >= tubeVertCount) break
        const end = Math.min(tubeVertCount, base + sides)
        for (let j = base; j < end; j++) {
          tubeWeights[j] = w
        }
      }
    }
  }

  return { surfaceWeights, tubeWeights }
}
