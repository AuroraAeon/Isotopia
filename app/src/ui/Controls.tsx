import { useState, useRef, useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { ArrowLeftRight, Check, ChevronLeft, ChevronRight, Search, X } from 'lucide-react'
import { knots, knotId, torus } from './data.ts'
import { letter, type Braid, type Ribbon } from '../math/braid.ts'
import { exponentFromSpeed, speedFromExponent } from '../view/particles.ts'
import { MathFormula } from './MathFormula.tsx'

export type T = (en: string, zh: string) => string

export function Icon({ label, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" className="icon" aria-label={label} title={label} {...rest}>{children}</button>
}

export function Tabs({ tabs, selected, set, label }: { tabs: string[]; selected: number; set: (n: number) => void; label: string }) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="tabs"
      onKeyDown={e => {
        const n = tabs.length
        const i = ({ ArrowRight: (selected + 1) % n, ArrowLeft: (selected + n - 1) % n, Home: 0, End: n - 1 } as Record<string, number>)[e.key]
        if (typeof i === 'number') {
          e.preventDefault()
          ;(e.currentTarget.children[i] as HTMLElement).focus()
          set(i)
        }
      }}
    >
      {tabs.map((tab, i) => (
        <button
          type="button"
          role="tab"
          id={'tab' + i}
          key={i}
          tabIndex={selected === i ? 0 : -1}
          aria-selected={selected === i}
          onClick={e => {
            set(i)
            e.currentTarget.scrollIntoView({ inline: 'nearest', block: 'nearest' })
          }}
        >
          {tab}
        </button>
      ))}
    </div>
  )
}

export function Slider({ label, value, change, min = 0, max = 1, step = .05, suffix = '', disabled = false }: {
  label: string; value: number; change: (v: number) => void; min?: number; max?: number; step?: number; suffix?: string; disabled?: boolean
}) {
  return (
    <label className="slider">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={value}
        onChange={e => change(e.target.valueAsNumber)}
        style={{ backgroundSize: (100 * (value - min) / (max - min)) + '% 100%' }}
      />
      <output>{Number(value.toFixed(2))}{suffix}</output>
    </label>
  )
}

export function SpeedSlider({ label, value, change, disabled = false, detail }: {
  label: string; value: number; change: (v: number) => void; disabled?: boolean; detail?: string
}) {
  const exp = exponentFromSpeed(value)
  const display = Number(value.toFixed(2)) + '×'
  const reset = () => { if (!disabled && value !== 1) change(1) }
  const hint = detail ? display + ' (' + detail + ')' : display
  return (
    <label className="slider">
      <span>{label}</span>
      <input
        type="range"
        min={-2}
        max={2}
        step={0.1}
        disabled={disabled}
        value={exp}
        aria-valuetext={hint}
        title={hint}
        onChange={e => change(speedFromExponent(e.target.valueAsNumber))}
        onDoubleClick={reset}
        style={{ backgroundSize: (100 * (exp + 2) / 4) + '% 100%' }}
      />
      <output title={hint} onDoubleClick={reset}>{display}</output>
    </label>
  )
}

export function Toggle({ label, checked, change, disabled }: {
  label: string; checked: boolean; change: (b: boolean) => void; disabled?: boolean
}) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={e => change(e.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

export function Group({ title, side, children }: { title: string; side?: ReactNode; children: ReactNode }) {
  return (
    <section className="group">
      <div className="group-heading"><h3>{title}</h3>{side}</div>
      {children}
    </section>
  )
}

export function Modal({ title, close, children, wide = false, t }: {
  title: string; close: () => void; children: ReactNode; wide?: boolean; t: T
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    el.querySelector<HTMLElement>('[data-first]')?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialog-heading"
      className={wide ? 'wide' : ''}
      onCancel={close}
      onClick={e => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect()
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close()
        }
      }}
    >
      <header>
        <h1 id="dialog-heading">{title}</h1>
        <Icon label={t('Close', '关闭')} onClick={close}><X /></Icon>
      </header>
      {children}
    </dialog>
  )
}

export function Library({ load, active, t }: { load: (s: string) => void; active: string; t: T }) {
  const [query, setQuery] = useState('')
  const [genus, setGenus] = useState('*')
  const [cross, setCross] = useState('*')
  const ref = useRef<HTMLDivElement>(null)
  const q = query.trim().replaceAll(' ', '')
  const rows = knots.filter(k =>
    (genus === '*' || k.genus === Number(genus)) &&
    (cross === '*' || k.id.startsWith(cross + '_')) &&
    (!q || k.id.includes(q) || k.alias.includes(q) || k.word.includes(q) || k.dt.join(',') === q),
  )
  useEffect(() => { ref.current?.scrollTo(0, 0) }, [query, genus, cross])
  return (
    <>
      <div className="filters">
        <label className="search">
          <Search />
          <input
            data-first
            type="search"
            aria-label={t('Search knots', '搜索纽结')}
            value={query}
            maxLength={120}
            placeholder={t('Name, braid or DT', '编号、辫词或 DT 码')}
            onChange={e => setQuery(e.target.value)}
          />
        </label>
        <select aria-label={t('Crossings', '交叉数')} value={cross} onChange={e => setCross(e.target.value)}>
          <option value="*">{t('Crossings', '交叉数')}</option>
          {[3, 4, 5, 6, 7, 8, 9, 10].map(n => <option key={n}>{n}</option>)}
        </select>
        <select aria-label={t('Knot genus', '结属')} value={genus} onChange={e => setGenus(e.target.value)}>
          <option value="*">{t('Genus', '结属')}</option>
          {[1, 2, 3, 4].map(n => <option key={n}>{n}</option>)}
        </select>
      </div>
      <div ref={ref} className="table-scroll">
        <table aria-label={t('249-knot catalog', '249 纽结表')}>
          <thead>
            <tr>
              <th scope="col">{t('Knot', '纽结')}</th>
              <th scope="col">{t('Alias', '别名')}</th>
              <th scope="col">{t('Braid', '辫词')}</th>
              <th scope="col"><MathFormula tex="g(K)" /></th>
              <th scope="col"><MathFormula tex="g(\Sigma)" /></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(k => (
              <tr key={k.id} data-active={active === k.word} onClick={() => load(k.word)}>
                <td>
                  <button type="button" aria-label={k.id} onClick={e => { e.stopPropagation(); load(k.word) }}>
                    {knotId(k.id)}{active === k.word && <Check />}
                  </button>
                </td>
                <td>{k.alias}</td>
                <td><code>{k.word}</code></td>
                <td>{k.genus}</td>
                <td>{(k.word.length + 64 - Math.max(...Array.from(k.word.toUpperCase(), c => c.charCodeAt(0)))) / 2}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p>{t('No matching knots.', '没有匹配的纽结。')}</p>}
      </div>
      <footer className="table-note">
        <code>{rows.length} / {knots.length}</code>
        <span>
          <MathFormula tex="g(K)" /> {t('from knot table · ', '为表列结属 · ')}
          <MathFormula tex="g(\Sigma)" /> {t('from braid closure', '为闭辫曲面属')}
        </span>
      </footer>
    </>
  )
}

export function Torus({ load, t }: { load: (s: string) => void; t: T }) {
  const [p, P] = useState('2')
  const [q, Q] = useState('3')
  const [error, fail] = useState('')
  return (
    <form onSubmit={e => { e.preventDefault(); try { load(torus(Number(p), Number(q))); fail('') } catch (err) { fail(String(err)) } }}>
      <div className="row">
        <label><MathFormula tex="p" /><input type="number" required min="1" max="27" value={p} onChange={e => P(e.target.value)} /></label>
        <Icon label={t('Swap', '交换')} onClick={() => { P(q); Q(p) }}><ArrowLeftRight /></Icon>
        <label><MathFormula tex="q" /><input type="number" required min="-4096" max="4096" value={q} onChange={e => Q(e.target.value)} /></label>
        <button type="submit" className="solid">{t('Build', '生成')}</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}

// Windowing keeps the diagram's DOM bounded even at the parser limit.
export function Diagram({ b, bands, reduced = false, flip, select, t }: {
  b: Braid; bands?: Ribbon[]; reduced?: boolean; flip: (k: number) => void; select: (k: number) => void; t: T
}) {
  const [start, scroll] = useState(0)
  const [focus, setFocus] = useState(-1)
  const activeBands = bands ?? b.bands
  const m = activeBands.length, n = b.n
  const size = 8, offset = Math.min(start, Math.max(0, m - size))
  const page = activeBands.slice(offset, offset + size)
  const rows = Math.max(n - 1, 1), h = Math.max(66, Math.min(440, rows * 26 + 20)), unit = (h - 20) / rows
  const w = 288 / Math.max(1, page.length)
  const y = (lane: number) => n === 1 ? h / 2 : h - 10 - (lane - 1) * unit
  const hover = (i: number) => { select(i); setFocus(i) }

  useEffect(() => { scroll(0) }, [m, reduced])
  useEffect(() => () => select(-1), [select])

  return (
    <div className="diagram" data-reduced={reduced ? 'true' : undefined} onMouseLeave={() => hover(-1)}>
      <svg role="img" aria-label={reduced ? t('Reduced band diagram', '约化扭带图') : t('Braid diagram', '辫图')} viewBox={'0 0 300 ' + h}>
        <g transform="translate(6 0)" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round">
          {page.length === 0 && Array.from({ length: n }, (_, i) => <path key={i} d={'M0 ' + y(i + 1) + ' h288'} />)}
          {page.map((r, k) => {
            const top = y(r.j), bottom = y(r.i), over = r.twist > 0, ext = Math.abs(r.twist) > 1
            const crossDisk = r.j > r.i + 1
            const bandIdx = offset + k
            const signedTwist = (r.twist > 0 ? '+' : '−') + Math.abs(r.twist)
            const path = (rise: boolean) =>
              'M0 ' + (rise ? bottom : top) + ' C' + (w * .4) + ' ' + (rise ? bottom : top) + ' ' + (w * .6) + ' ' + (rise ? top : bottom) + ' ' + w + ' ' + (rise ? top : bottom)
            const midY = (top + bottom) / 2
            const boxH = Math.max(20, Math.min(bottom - top + 4, unit + 8))
            const boxY = midY - boxH / 2
            return (
              <g
                key={bandIdx}
                transform={'translate(' + w * k + ' 0)'}
                color={focus === bandIdx ? 'var(--accent)' : undefined}
                data-band-index={bandIdx}
                data-band-i={r.i}
                data-band-j={r.j}
                data-sign={r.twist > 0 ? '+' : '-'}
                data-over={over ? 'rising' : 'falling'}
              >
                {Array.from({ length: n }, (_, i) =>
                  i + 1 === r.i || i + 1 === r.j ? null : <path key={i} d={'M0 ' + y(i + 1) + ' h' + w} />,
                )}
                {ext ? (
                  <>
                    <path d={'M0 ' + top + ' H' + w + ' M0 ' + bottom + ' H' + w} />
                    <path d={path(!over)} strokeOpacity="0.28" />
                    <path d={path(over)} stroke="var(--accent)" strokeOpacity="0.38" />
                    <rect
                      strokeWidth="1.5"
                      stroke={over ? 'var(--accent)' : 'currentColor'}
                      x={w * .16}
                      y={boxY}
                      width={w * .68}
                      height={boxH}
                      rx="4"
                      fill="var(--panel)"
                    />
                    <text
                      textAnchor="middle"
                      x={w / 2}
                      y={midY + 3.5}
                      stroke="none"
                      fill={over ? 'var(--accent)' : 'currentColor'}
                      fontSize="10.5"
                      fontWeight="600"
                    >
                      {signedTwist}
                    </text>
                  </>
                ) : (
                  <>
                    {crossDisk && <path d={path(!over)} stroke="var(--panel)" strokeWidth="6.5" />}
                    <path d={path(!over)} />
                    <path d={path(over)} stroke="var(--panel)" strokeWidth="7" />
                    <path d={path(over)} stroke="var(--accent)" />
                  </>
                )}
              </g>
            )
          })}
        </g>
      </svg>
      <div className="pickers">
        {page.map((r, k) => {
          const bandIdx = offset + k
          const readOnly = Boolean(reduced || r.j > r.i + 1)
          const absTwist = Math.abs(r.twist)
          const label = readOnly
            ? (r.twist < 0 ? '−' : '') + 'a(' + r.i + ',' + r.j + ')' + (absTwist > 1 ? '^' + absTwist : '')
            : letter(r.i * Math.sign(r.twist)) + (absTwist === 1 ? '' : absTwist)
          const parityNote = absTwist > 1
            ? (absTwist & 1 ? t('odd half-twists', '奇数次半扭') : t('even half-twists', '偶数次半扭'))
            : ''
          const actionTitle = readOnly
            ? t('Inspect reduced band ', '高亮查看约化扭带 ') + label
            : t('Reverse crossing ', '翻转交叉 ') + (bandIdx + 1) + (parityNote ? ' · ' + parityNote : '')
          return (
            <button
              type="button"
              key={bandIdx}
              title={actionTitle}
              aria-label={actionTitle}
              aria-disabled={readOnly || undefined}
              data-readonly={readOnly ? 'true' : undefined}
              onFocus={() => hover(bandIdx)}
              onBlur={() => hover(-1)}
              onMouseEnter={() => hover(bandIdx)}
              onClick={() => { if (!readOnly) flip(bandIdx) }}
            >
              {label}
            </button>
          )
        })}
      </div>
      {m > size && (
        <div className="row">
          <Icon label={t('Previous bands', '前一组')} disabled={!offset} onClick={() => scroll(Math.max(0, offset - size))}>
            <ChevronLeft />
          </Icon>
          <input
            aria-label={t('First band', '起始扭带')}
            type="range"
            value={offset}
            onChange={e => scroll(e.target.valueAsNumber)}
            min={0}
            max={m - size}
          />
          <code>{offset + 1}–{offset + page.length}/{m}</code>
          <Icon label={t('Next bands', '后一组')} disabled={offset + size >= m} onClick={() => scroll(Math.min(m - size, offset + size))}>
            <ChevronRight />
          </Icon>
        </div>
      )}
    </div>
  )
}
