import type { Braid } from '../math/braid.ts'
import type { Invariants } from '../math/invariants.ts'
import type { Built } from './jobs.ts'
import { bandsearchRecord, entryOf, download } from './data.ts'
import { Group, type T } from './Controls.tsx'
import { Download } from 'lucide-react'

function Info({ k, v }: { k: string; v: string | number }) {
  return <div className="info"><dt>{k}</dt><dd>{v}</dd></div>
}

export function MathPanel({ b, built, inv, t, change, reduced, problem, retry, fileName }: {
  b: Braid; built?: Built; inv?: Invariants; t: T; change: () => void; reduced: boolean; problem?: string; retry: () => void; fileName: string
}) {
  const ref = entryOf(b), knot = b.count === 1
  const g = built?.g, alt = built?.alt
  const positiveAny = !!b.generators?.length && b.generators.every(i => i > 0)
  const positive = knot && positiveAny
  const lower = knot && inv?.span != null ? inv.span / 2 : undefined
  const bound = lower != null && g ? (lower === g.genus ? 'g(K) = ' + lower : lower + ' ≤ g(K) ≤ ' + g.genus) : null
  const a = inv?.coefficients
  // Next-to-top HFK rank via second Alexander coefficient applies strictly to single-component positive knots (k = 1).
  const floer = positive && a && a.length >= 3 && a.at(-1) === '1' ? String(-BigInt(a[a.length - 2])) : null
  const homogeneousFibered = b.homogeneous && b.parts === 1 && b.bands.length > 0
  const record = bandsearchRecord(b, built, inv, ref)

  return (
    <>
      <Group title={t('Surface', '曲面拓扑')}>
        {g && (
          <>
            <dl>
              <Info k={t('Disks / bands', '盘数 / 带数')} v={b.n + ' / ' + (alt?.bands.length ?? b.bands.length)} />
              <Info k={t('Connected pieces', '曲面连通分量')} v={g.parts} />
              <Info k={t('Boundary components', '边界分量')} v={b.count} />
              <Info k={t('Euler characteristic χ', '欧拉示性数 χ')} v={g.chi} />
              <Info k={t('Surface genus g(Σ)', '曲面总属 g(Σ)')} v={g.genus} />
              {ref && <Info k={t('Table genus g(K)', '表列结属 g(K)')} v={ref.genus} />}
            </dl>
            <div className="formula">2g(Σ) = 2 × {g.parts} − {b.count} − ({g.chi})</div>
          </>
        )}
        {bound && <p className="bound">{bound}<small>{t('Alexander span & surface', 'Alexander 跨度与当前曲面')}</small></p>}
        {b.generators && (
          <button type="button" className="solid full" onClick={change}>
            {reduced ? t('Restore braid surface', '还原逐字闭辫曲面') : t('Search for fewer bands', '搜索更少扭带的曲面')}
          </button>
        )}
        {alt && g && (
          <>
            <p>
              {b.bands.length} → {alt.bands.length} {t('bands', '条带')} · {alt.explored.toLocaleString()} {t('states', '个状态')}
              {alt.limited ? t(' · capped', ' · 达上限') : ''}
            </p>
            {knot && g.genus !== lower && <p>{t('Heuristic search; does not certify minimal genus.', '启发式搜索，未证明属最小。')}</p>}
            <details>
              <summary>{t('Band word & moves', '带词与变换记录')}</summary>
              <p className="mono">{alt.bands.map(x => (x.sign < 0 ? '−' : '') + 'a(' + x.i + ',' + x.j + ')').join(' ') || '1'}</p>
              {record && (
                <button
                  type="button"
                  className="outline"
                  onClick={() => download(new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }), fileName + '-moves.json')}
                >
                  <Download />{t('Save moves · JSON', '保存变换记录 · JSON')}
                </button>
              )}
            </details>
          </>
        )}
      </Group>
      {!b.generators ? (
        <Group title={t('Twisted bands', '多扭带')}>
          <p>{t('Numeric suffixes twist one band. Artin polynomial invariants require unit crossings.', '数字后缀表示单条带多次半扭；多项式不变量需要单位 Artin 交叉。')}</p>
        </Group>
      ) : (
        <>
          <Group title={t('Closure', '闭辫')}>
            <dl>
              <Info k={t('Writhe', '扭数 w')} v={b.writhe!} />
              <Info k={t('Permutation', '置换像')} v={b.permutation.join(' ')} />
              {ref && <Info k={t('Table DT', '表列 DT 码')} v={ref.dt.join(' ')} />}
              {homogeneousFibered && <Info k={t('Homogeneous braid', '齐次辫')} v={t('Fibered · visually prime', '纤维化 · 视觉素')} />}
            </dl>
            {homogeneousFibered && (
              <p className="cite">Feller, Lewark &amp; Orbegozo Rodriguez (arXiv:2408.15730)</p>
            )}
            {!knot && (
              <details>
                <summary>{t('Pairwise linking numbers', '两两环绕数')}</summary>
                <div role="region" aria-label={t('Linking matrix', '环绕矩阵')} tabIndex={0} className="matrix">
                  <table>
                    <tbody>{b.linking.map((row, i) => <tr key={i}>{row.map((v, j) => <td key={j}>{i === j ? '·' : v}</td>)}</tr>)}</tbody>
                  </table>
                </div>
              </details>
            )}
          </Group>
          <Group title={t('Invariants', '不变量')}>
            {problem ? (
              <p role="alert">{problem} <button type="button" onClick={retry}>{t('Retry', '重试')}</button></p>
            ) : inv ? (
              <>
                <dl>
                  <Info k={t('Determinant', '行列式')} v={inv.determinant ?? '—'} />
                  <Info k={t('Alexander span', 'Alexander 跨度')} v={inv.span ?? '—'} />
                  {inv.computeMs !== undefined && <Info k={t('Compute time', '计算耗时')} v={inv.computeMs.toFixed(2) + ' ms'} />}
                </dl>
                <div className="polynomial">Δ(t) = {inv.alexander ?? '—'}</div>
                <div className="polynomial">V(t) = {inv.jones ?? '—'}</div>
                {inv.reason && <p>{inv.reason}</p>}
              </>
            ) : (
              <p role="status">{t('Computing…', '计算中…')}</p>
            )}
          </Group>
          {g && (
            <Group title={t('Projection & fibration', '投影与纤维化')}>
              <dl>
                {positive && !alt ? (
                  <Info k={t('Band crossing number', '最小带交叉数')} v={'c(Σ) = ' + (2 * b.genus)} />
                ) : (
                  <Info k={t('Band crossing bound', '带交叉数下界')} v={'c(Σ) ≥ ' + Math.max(g.genus, inv?.projectionLowerBound ?? 0)} />
                )}
                {floer && <Info k={t('Next-to-top HFK rank', '次顶层 HFK 秩')} v={floer} />}
                {!knot && positiveAny && (
                  <Info k={t('Maslov −1 HFK rank', 'Maslov −1 层 HFK 秩')} v={'p + ' + (b.count - 1)} />
                )}
              </dl>
              <p className="cite">
                {t(
                  'Baader, Jörg & Villar (arXiv:2612.10656v1): Theorem 2 lower bound holds for all k ≥ 1; Corollary 1 gives c(Σ) = 2g for positive braid knots.',
                  'Baader、Jörg 与 Villar (arXiv:2612.10656v1)：定理 2 对所有 k ≥ 1 成立；推论 1 给出正辫纽结 c(Σ) = 2g。',
                )}
              </p>
              {floer && (
                <p className="cite">
                  {t(
                    'Cheng & Hedden (arXiv:2504.13005v2) and Ito (arXiv:2005.13188): rank from second Alexander coefficient (k = 1 positive braid).',
                    'Cheng–Hedden (arXiv:2504.13005v2) 与 Ito (arXiv:2005.13188)：单分量正辫次顶层 HFK 秩由 Alexander 次高项给出。',
                  )}
                </p>
              )}
              {!knot && positiveAny && (
                <p className="cite">
                  {t(
                    'Cheng (arXiv:2610.16539): fibered positive k-component link has rank p + k − 1 in Maslov grading −1 (p = prime connected-sum factors).',
                    'Cheng (arXiv:2610.16539)：k 分量纤维化正链环在 Maslov −1 层的 HFK 秩为 p + k − 1（p 为素连通和因子数）。',
                  )}
                </p>
              )}
            </Group>
          )}
        </>
      )}
    </>
  )
}
