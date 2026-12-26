import katex from 'katex'

export type LatexRenderResult =
  | { ok: true; html: string }
  | { ok: false; fallback: string }

const MAX_TEX_LENGTH = 8192

const SUPERSCRIPT_MAP: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
}

export function renderLatex(tex: string, displayMode = false): LatexRenderResult {
  if (typeof tex !== 'string' || tex.trim().length === 0 || tex.length > MAX_TEX_LENGTH) {
    return { ok: false, fallback: typeof tex === 'string' ? tex : '' }
  }
  try {
    const html = katex.renderToString(tex, {
      displayMode,
      throwOnError: true,
      strict: 'ignore',
      output: 'htmlAndMathml',
      trust: false,
      maxExpand: 500,
      maxSize: 20,
    })
    return { ok: true, html }
  } catch {
    return { ok: false, fallback: tex }
  }
}

export function polyToLatex(expr: string): string {
  if (typeof expr !== 'string') return ''
  const trimmed = expr.trim()
  if (!trimmed) return ''
  return trimmed
    .replace(/\u2212/g, '-')
    .replace(/([⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+)/g, run => {
      const ascii = Array.from(run, ch => SUPERSCRIPT_MAP[ch] ?? ch).join('')
      return `^{${ascii}}`
    })
    .replace(/\^\(\s*([+-]?\d+(?:\/\d+)?)\s*\)/g, '^{$1}')
    .replace(/\^([+-]?\d+(?:\/\d+)?)/g, '^{$1}')
}

export function bandWordToLatex(bands: readonly { i: number; j: number; sign: number }[]): string {
  if (!bands || bands.length === 0) return '1'
  return bands
    .map(b => `${b.sign < 0 ? '-' : ''}a_{${b.i},${b.j}}`)
    .join('\\,\\allowbreak ')
}

export type MathFormulaProps = {
  tex: string
  displayMode?: boolean
  fallback?: string
  className?: string
}

export function MathFormula({ tex, displayMode = false, fallback, className }: MathFormulaProps) {
  const res = renderLatex(tex, displayMode)
  if (!res.ok) {
    return (
      <code
        className={['math-fallback', className].filter(Boolean).join(' ')}
        data-math-fallback="true"
      >
        {fallback ?? res.fallback}
      </code>
    )
  }
  const cls = [displayMode ? 'math-block' : 'math-inline', className].filter(Boolean).join(' ')
  if (displayMode) {
    return <div className={cls} dangerouslySetInnerHTML={{ __html: res.html }} />
  }
  return <span className={cls} dangerouslySetInnerHTML={{ __html: res.html }} />
}
