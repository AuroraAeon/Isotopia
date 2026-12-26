import catalog from '../catalog.json'
import { parse, type Braid } from '../math/braid.ts'
import type { Invariants } from '../math/invariants.ts'
import { exportBandsearchRecord, type BandsearchRecord, type Reduction } from '../math/reduce.ts'
import { defaults, layouts, type Shape } from '../mesh/model.ts'
import { initialLook, type Look } from '../view/style.ts'
import type { Geometry } from '../mesh/buffers.ts'

export const { presets, knots } = catalog
export type Entry = typeof knots[number]
const entries = new Map(knots.map(k => [k.word, k]))
const known = new Map(presets.map(k => [k.word, k.label]))

export function entryOf(b: Braid) { return entries.get(b.word) }
export const knotId = (id: string) => id.replace(/_(\d+)/g, (_, s: string) => Array.from(s, c => '₀₁₂₃₄₅₆₇₈₉'[Number(c)]).join(''))

export function nameOf(b: Braid) {
  const id = known.get(b.word) ?? entries.get(b.word)?.id
  if (id === 'Figure 8') return 'Figure eight'
  if (id === 'Hopf ring') return 'Hopf link'
  if (id === 'Borromean') return 'Borromean rings'
  if (id?.startsWith('P ')) return 'Pretzel ' + id.slice(2)
  if (id) return knotId(id)
  return b.count === 1 ? 'Custom knot' : 'Custom link'
}

export function torus(p: number, q: number) {
  if (!Number.isInteger(p) || p < 1 || p > 27 || !Number.isInteger(q) || Math.abs(q) > 4096 || !q || (p - 1) * Math.abs(q) > 4096)
    throw Error('Use 1 ≤ p ≤ 27, 1 ≤ |q| ≤ 4096 and (p − 1)|q| ≤ 4096.')
  const row = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.slice(0, p - 1)
  return (q > 0 ? row : row.toLowerCase()).repeat(Math.abs(q))
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  try { a.click() }
  finally {
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
}

export async function wavefront(g: Geometry) {
  const { positions: p, faces: f, loops } = g
  const chunks: string[] = []
  let s = '# Isotopia oriented surface\no surface\n'
  for (let i = 0; i < p.length; i += 3) {
    s += 'v ' + p[i] + ' ' + p[i + 1] + ' ' + p[i + 2] + '\n'
    if (i % 36000 === 0) { chunks.push(s); s = ''; await new Promise(r => setTimeout(r, 0)) }
  }
  for (let i = 0; i < f.length; i += 3) {
    s += 'f ' + (f[i] + 1) + ' ' + (f[i + 1] + 1) + ' ' + (f[i + 2] + 1) + '\n'
    if (i % 36000 === 0) { chunks.push(s); s = ''; await new Promise(r => setTimeout(r, 0)) }
  }
  loops.forEach((l, i) => {
    s += 'g boundary_' + (i + 1) + '\n'
    for (let j = 0; j < l.length; j += 128) {
      s += 'l'
      for (let k = j; k <= Math.min(j + 128, l.length); k++) s += ' ' + (l[k % l.length] + 1)
      s += '\n'
    }
  })
  return new Blob([...chunks, s], { type: 'text/plain' })
}

export function bandsearchRecord(
  b: Braid,
  built?: { g: Geometry; alt?: Reduction },
  inv?: Invariants,
  entry?: Entry,
): BandsearchRecord | null {
  if (!built?.alt) return null
  return exportBandsearchRecord({
    knotId: entry?.id ?? null,
    originalWord: b.word,
    strands: b.n,
    generators: b.generators,
    initialBands: b.bands.map(r => ({ i: r.i, j: r.j, sign: (r.twist < 0 ? -1 : 1) as 1 | -1 })),
    reduction: built.alt,
    before: {
      disks: b.n,
      bandCount: b.bands.length,
      chi: b.chi,
      parts: b.parts,
      components: b.count,
      genus: b.genus,
    },
    after: {
      disks: b.n,
      bandCount: built.alt.bands.length,
      chi: built.g.chi,
      parts: built.g.parts,
      components: built.g.loops.length,
      genus: built.g.genus,
    },
    invariantsVerified: Boolean(inv && (inv.alexander !== null || inv.jones !== null)),
    alexander: inv?.alexander ?? null,
    jones: inv?.jones ?? null,
  })
}

export type Project = { version: 1; raw: string; look: Look; shape: Shape; reduced: boolean }
export const example: Project = { version: 1, raw: 'AbAb', look: initialLook, shape: defaults, reduced: false }

export function readProject(input: string): Project {
  if (input.length > 262144) throw Error('Scene exceeds 256 KiB.')
  const data = JSON.parse(input) as Record<string, unknown>
  const reject = (): never => { throw Error('Invalid Isotopia project.') }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== 1 || typeof data.raw !== 'string' || typeof data.reduced !== 'boolean') {
    return reject()
  }
  const b = parse(data.raw)
  const numeric: Record<string, number[]> = {
    width: [.35, 1.55], height: [.6, 1.65], bow: [.5, 1.6], taper: [0, .8],
    resolution: [1, 4, 1], smooth: [0, 8, 1], refine: [0, 3, 1], repulsion: [0, 3],
    opacity: [.1, 1], gloss: [0, 1], thickness: [.25, 2], focal: [18, 60],
    light: [-180, 180], texture: [0, 3, 1], textureScale: [1, 30],
    dissolveSpeed: [.25, 4], flightSpeed: [.25, 4], settleSpeed: [.25, 4],
  }
  const optionalLookKeys = new Set(['transitions', 'dissolveSpeed', 'flightSpeed', 'settleSpeed'])
  function read<T extends Shape | Look>(obj: unknown, template: T, optional?: Set<string>): T {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return reject()
    const record = obj as Record<string, unknown>
    const values = Object.entries(template).map(([k, v]) => {
      if (!Object.hasOwn(record, k)) {
        if (optional?.has(k)) return [k, v]
        return reject()
      }
      const val = record[k]
      if (typeof val !== typeof v) return reject()
      if (typeof val === 'string') {
        if (k === 'layout') {
          const normalized = val === 'Tapered' ? 'Disk-band' : val
          if (!layouts.some(x => x === normalized)) return reject()
          return [k, normalized]
        }
        if (!/^#[a-f0-9]{6}$/i.test(val)) return reject()
      }
      if (typeof val === 'number') {
        const [min, max, integer] = numeric[k]
        if (!Number.isFinite(val) || val < min || val > max || (integer && !Number.isInteger(val))) return reject()
      }
      return [k, val]
    })
    return Object.fromEntries(values) as T
  }
  const look = read(data.look, initialLook, optionalLookKeys)
  const shape = read(data.shape, defaults)
  if (!look.surface && !look.boundary && !look.wire) return reject()
  return { version: 1, raw: data.raw, reduced: data.reduced && !!b.generators, look, shape }
}
