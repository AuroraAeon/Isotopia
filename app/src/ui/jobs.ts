import { useEffect, useMemo, useRef, useState } from 'react'
import Compute from '../worker.ts?worker&inline'
import type { Query } from '../worker.ts'
import type { Geometry } from '../mesh/buffers.ts'
import type { Reduction } from '../math/reduce.ts'
import type { Invariants } from '../math/invariants.ts'
import { defaults, type Shape } from '../mesh/model.ts'

export type Built = { g: Geometry; alt?: Reduction }
type Status<T> = { key: string; result?: T; error?: string }
type Spec = { kind: Query['kind']; word: string; reduced: boolean; target?: number }

const PREEMPT_MS = 120
const TIMEOUT_MS = 15_000

const sameSpec = (a: Spec, b: Spec) =>
  a.kind === b.kind && a.word === b.word && a.reduced === b.reduced && a.target === b.target

/** One in flight and one replaceable request per channel.
 * Active 'shape' workers keep running while (word, reduced, target) stays
 * unchanged so reduction caches finish cleanly during slider drags; obsolete
 * slow (>120ms) workers are preempted immediately when the input changes.
 */
export function useJob<T extends Built | Invariants>(
  kind: Query['kind'],
  word: string | null,
  shape: Shape = defaults,
  reduced = false,
  target?: number,
) {
  const key = useMemo(
    () => JSON.stringify([kind, word, shape, reduced, target]),
    [kind, word, shape, reduced, target],
  )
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
    const q: Query = { id, word, kind, shape, reduced, target }

    function dispatch() {
      const queued = pending.current
      if (!queued) return
      if (current.current) {
        const active = activeSpec.current
        if (active && !sameSpec(active, queued)) {
          const elapsed = performance.now() - active.startedAt
          if (elapsed >= PREEMPT_MS) {
            terminateWorker()
          } else {
            clearTimeout(preemptTimer.current)
            preemptTimer.current = window.setTimeout(() => {
              if (current.current && activeSpec.current && pending.current && !sameSpec(activeSpec.current, pending.current)) {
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
      activeSpec.current = { kind: req.kind, word: req.word, reduced: req.reduced, target: req.target, startedAt: performance.now() }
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
      pending.current = q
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
