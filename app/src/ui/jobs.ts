import { useEffect, useMemo, useRef, useState } from 'react'
import Compute from '../worker.ts?worker&inline'
import type { Query } from '../worker.ts'
import type { BraidEditDiff } from '../math/braidDiff.ts'
import type { Geometry } from '../mesh/buffers.ts'
import type { Reduction } from '../math/reduce.ts'
import type { Invariants } from '../math/invariants.ts'
import { defaults, normalizeLayout, type Shape, type SurfaceInfo } from '../mesh/model.ts'
import type { LayoutMorphData, MorphPose } from '../mesh/morph.ts'

export type JobHint = {
  fromShape?: Shape
  fromPose?: MorphPose
  prevSurface?: SurfaceInfo
  prevReduced?: boolean
}

export type Built = {
  g: Geometry
  alt?: Reduction
  morph?: LayoutMorphData
  diff?: BraidEditDiff
}

type Status<T> = { key: string; result?: T; error?: string }
type Spec = { kind: Query['kind']; word: string; reduced: boolean; target?: number; layout: string }

const PREEMPT_MS = 120
const TIMEOUT_MS = 15_000

const sameSpec = (a: Spec, b: Spec) =>
  a.kind === b.kind &&
  a.word === b.word &&
  a.reduced === b.reduced &&
  a.target === b.target &&
  a.layout === b.layout

const queryToSpec = (q: Query): Spec => ({
  kind: q.kind,
  word: q.word,
  reduced: q.reduced,
  target: q.target,
  layout: normalizeLayout(q.shape.layout as string),
})

/** One in flight and one replaceable request per channel.
 * Active 'shape' workers keep running while (word, reduced, target, layout) stays
 * unchanged so reduction caches finish cleanly during slider drags; obsolete
 * slow (>120ms) workers are preempted immediately when the input changes.
 */
export function useJob<T extends Built | Invariants>(
  kind: Query['kind'],
  word: string | null,
  shape: Shape = defaults,
  reduced = false,
  target?: number,
  hint?: JobHint,
) {
  const key = useMemo(
    () => JSON.stringify([kind, word, shape, reduced, target]),
    [kind, word, shape, reduced, target],
  )
  const hintRef = useRef<JobHint | undefined>(hint)
  hintRef.current = hint
  const [state, set] = useState<Status<T>>()
  const [retry, bump] = useState(0)
  const serial = useRef(0)
  const worker = useRef<Worker | null>(null)
  const pending = useRef<Query | null>(null)
  const current = useRef(0)
  const activeSpec = useRef<(Spec & { startedAt: number }) | null>(null)
  const timer = useRef(0)
  const preemptTimer = useRef(0)
  const next = useRef<() => void>(() => {})

  const terminateWorker = () => {
    clearTimeout(timer.current)
    clearTimeout(preemptTimer.current)
    worker.current?.terminate()
    worker.current = null
    current.current = 0
    activeSpec.current = null
  }

  useEffect(() => () => {
    terminateWorker()
    pending.current = null
  }, [])

  useEffect(() => {
    const id = ++serial.current
    pending.current = null
    clearTimeout(preemptTimer.current)
    if (word === null) {
      next.current = () => {}
      if (current.current && activeSpec.current && performance.now() - activeSpec.current.startedAt >= PREEMPT_MS) {
        terminateWorker()
      }
      return
    }
    const h = hintRef.current
    const q: Query = {
      id,
      word,
      kind,
      shape,
      reduced,
      target,
      ...(h?.fromShape ? { fromShape: h.fromShape } : null),
      ...(h?.fromPose ? { fromPose: h.fromPose } : null),
      ...(h?.prevSurface ? { prevSurface: h.prevSurface } : null),
      ...(h?.prevReduced !== undefined ? { prevReduced: h.prevReduced } : null),
    }

    function dispatch() {
      const queued = pending.current
      if (!queued) return
      const queuedSpec = queryToSpec(queued)
      if (current.current) {
        const active = activeSpec.current
        if (active && !sameSpec(active, queuedSpec)) {
          const elapsed = performance.now() - active.startedAt
          if (elapsed >= PREEMPT_MS) {
            terminateWorker()
          } else {
            clearTimeout(preemptTimer.current)
            preemptTimer.current = window.setTimeout(() => {
              if (current.current && activeSpec.current && pending.current && !sameSpec(activeSpec.current, queryToSpec(pending.current))) {
                terminateWorker()
                next.current()
              }
            }, Math.ceil(PREEMPT_MS - elapsed))
            return
          }
        } else {
          return
        }
      }

      const req = pending.current
      if (!req) return
      pending.current = null
      clearTimeout(preemptTimer.current)

      const fail = (message: string) => {
        if (current.current !== req.id) return
        terminateWorker()
        if (req.id === serial.current) set({ key, error: message })
        next.current()
      }

      current.current = req.id
      activeSpec.current = {
        kind: req.kind,
        word: req.word,
        reduced: req.reduced,
        target: req.target,
        layout: normalizeLayout(req.shape.layout as string),
        startedAt: performance.now(),
      }
      try {
        const thread = worker.current ?? (worker.current = new Compute())
        thread.onmessage = ({ data }) => {
          if (data.id !== req.id || current.current !== req.id) return
          clearTimeout(timer.current)
          clearTimeout(preemptTimer.current)
          current.current = 0
          activeSpec.current = null
          if (req.id === serial.current) set({ key, ...data })
          next.current()
        }
        thread.onmessageerror = () => fail('Result could not be decoded.')
        thread.onerror = e => {
          e.preventDefault()
          fail(e.message || 'Worker failed to load.')
        }
        timer.current = window.setTimeout(() => fail('Calculation stopped after 15 seconds.'), TIMEOUT_MS)
        thread.postMessage(req)
      } catch (e) {
        fail(String(e))
      }
    }

    next.current = dispatch
    const delay = kind === 'math' ? 75 : word.length > 120 ? 85 : 16
    const handle = window.setTimeout(() => {
      const latestHint = hintRef.current
      pending.current = {
        ...q,
        ...(latestHint?.fromShape ? { fromShape: latestHint.fromShape } : null),
        ...(latestHint?.fromPose ? { fromPose: latestHint.fromPose } : null),
        ...(latestHint?.prevSurface ? { prevSurface: latestHint.prevSurface } : null),
        ...(latestHint?.prevReduced !== undefined ? { prevReduced: latestHint.prevReduced } : null),
      }
      dispatch()
    }, delay)
    return () => {
      clearTimeout(handle)
      clearTimeout(preemptTimer.current)
      pending.current = null
    }
  }, [key, retry])

  const valid = state?.key === key
  return {
    result: valid ? state.result : undefined,
    error: valid ? state.error : undefined,
    retry: () => {
      set(undefined)
      bump(i => i + 1)
    },
  }
}
