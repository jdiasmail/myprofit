import type { Benchmark, Evolution, EvolutionMonth, IncomeEntry } from '@carteira/domain'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, Download, Info, Plus, RefreshCw } from 'lucide-react'
import { Fragment, useState } from 'react'
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { download } from './tax-format'
import { D, Empty, Facts, format, labels, money, pct, request, tone, usePortfolio } from './ui'
import './evolution.css'

const names = ['IBOV', 'CDI', 'IPCA', 'IFIX', 'IDIV', 'S&P 500'] as const
const colors = ['var(--blue)', 'var(--gold)', 'var(--purple)', '#de7599', '#25afbe', '#eb9158']
const monthNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
function monthLabel(month: string) {
  const [year, m] = month.split('-')
  return `${monthNames[parseInt(m, 10) - 1]}/${year.slice(-2)}`
}
const displayDate = (date: string) => date.split('-').reverse().join('/')
const scale = (v: string | null) => (v === null ? null : new D(v).toNumber())
function variation(value: string | null) {
  return value === null ? '—' : (new D(value).gt(0) ? '+' : '') + pct(value)
}
function range(period: string, current: string) {
  if (period.length === 4)
    return { from: `${period}-01`, to: period === current.slice(0, 4) ? current : `${period}-12` }
  const start = new Date(`${current}-01T00:00:00Z`)
  start.setUTCMonth(start.getUTCMonth() + 1 - parseInt(period, 10))
  return { from: start.toISOString().slice(0, 7), to: current }
}
function csv(view: Evolution) {
  const percent = (value: string | null) => (value === null ? null : new D(value).mul(100).toFixed())
  const values = [
    [
      'Mês',
      'Mensal (%)',
      'Acumulado (%)',
      `Patrimônio (${view.base})`,
      'Compras',
      'Vendas',
      'Realizado',
      'Proventos brutos',
      'Resultado',
      'Base',
      ...names.map((n) => `${n} acumulado (%)`),
    ],
    ...view.rows.map((r) => [
      r.month,
      percent(r.monthly),
      percent(r.accumulated),
      r.value,
      r.purchases,
      r.sales,
      r.realized,
      r.income,
      r.result,
      r.basis,
      ...names.map((n) => percent(r.comparisons[n])),
    ]),
  ]
  return `\uFEFF${values.map((row) => row.map((v) => `"${(v ?? '—').replace('.', ',')}"`).join(';')).join('\r\n')}`
}

function Charts({ view }: { view: Evolution }) {
  const { cash } = usePortfolio()
  const [hidden, setHidden] = useState<Benchmark[]>([])
  const show = names.filter((n) => !hidden.includes(n))
  const rows = view.rows
  const data = rows.map((r) => ({
    month: r.month,
    value: scale(r.value),
    income: scale(r.income),
    portfolio: scale(r.accumulated),
    ...Object.fromEntries(names.map((n) => [n, scale(r.comparisons[n])])),
  }))
  // Abertura apenas no gráfico: não cria competência, patrimônio ou proventos.
  const first = rows[0]
  const opening = {
    month: 'inicio',
    portfolio: first.accumulated === null ? null : 0,
    ...Object.fromEntries(names.map((n) => [n, first.comparisons[n] === null ? null : 0])),
  }
  const firstPortfolio = rows.find((r) => r.accumulated !== null)
  const last = rows.at(-1)
  const axis = { fontSize: 11, fill: 'var(--muted)' }
  const x = (
    <XAxis
      dataKey="month"
      interval="preserveStartEnd"
      minTickGap={12}
      tickFormatter={(m) => (m === 'inicio' ? 'Início' : monthLabel(m))}
      tick={axis}
      axisLine={false}
      tickLine={false}
      dy={6}
    />
  )
  const grid = <CartesianGrid stroke="var(--border)" vertical={false} strokeDasharray="3 3" />
  function tooltip(label: unknown, comparison: boolean) {
    if (comparison && label === 'inicio')
      return <div className="evTooltip">Abertura de {monthLabel(view.from)} · 0,00%</div>
    const r = rows.find((row) => row.month === label)
    if (!r) return null
    return (
      <div className="evTooltip">
        <b>{monthLabel(r.month)}</b>
        {comparison ? (
          <>
            <div>
              Carteira <b>{variation(r.accumulated)}</b>
            </div>
            {show.map((n) => (
              <div key={n}>
                {n}
                <b>{variation(r.comparisons[n])}</b>
              </div>
            ))}
          </>
        ) : (
          <>
            <div>
              Patrimônio <b>{cash(r.value)}</b>
            </div>
            <div>
              Proventos <b>{cash(r.income)}</b>
            </div>
          </>
        )}
      </div>
    )
  }
  const hasPortfolio = !!firstPortfolio
  return (
    <div className="pair evCharts">
      <section className="card">
        <div className="heading">
          <h2>Evolução acumulada</h2>
          <strong className={`sensitive ${tone(last?.accumulated)}`}>
            {variation(last?.accumulated ?? null)}
          </strong>
        </div>
        <div className="evChart sensitive">
          {hasPortfolio || show.some((n) => rows.some((r) => r.comparisons[n] !== null)) ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={[opening, ...data]} margin={{ left: 0, right: 12, top: 12, bottom: 5 }}>
                {grid}
                {x}
                <YAxis
                  width={53}
                  tick={axis}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `${format(new D(v).times(100).toFixed(), 1)}%`}
                />
                <ReferenceLine y={0} stroke="var(--quiet)" />
                <Tooltip content={({ label }) => tooltip(label, true)} />
                {show.map((n) => (
                  <Line
                    key={n}
                    dataKey={n}
                    isAnimationActive={false}
                    stroke={colors[names.indexOf(n)]}
                    strokeWidth={1.65}
                    dot={false}
                    strokeDasharray="4 3"
                  />
                ))}
                <Line
                  dataKey="portfolio"
                  isAnimationActive={false}
                  stroke="var(--mint)"
                  strokeWidth={2.7}
                  dot={{ r: 2.5, fill: 'var(--mint)', strokeWidth: 0 }}
                />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <Empty>Sem retornos calculáveis. Confira os fechamentos na tabela mensal.</Empty>
          )}
        </div>
        <div className="evLegend">
          <span>
            <i style={{ background: 'var(--mint)' }} />
            Carteira
          </span>
          {names.map((n, i) => {
            const latest = rows.findLast((r) => r.comparisons[n] !== null)
            const available = !!latest
            const active = !hidden.includes(n)
            return (
              <button
                type="button"
                key={n}
                disabled={!available}
                aria-pressed={active && available}
                onClick={() => setHidden(active ? [...hidden, n] : hidden.filter((k) => k !== n))}
              >
                <i style={{ background: colors[i] }} />
                {n} <b className="sensitive">{variation(latest?.comparisons[n] ?? null)}</b>
                {latest && latest.month !== view.to && <small>até {monthLabel(latest.month)}</small>}
              </button>
            )
          })}
        </div>
        <p className="hint">
          Retornos em {view.base} desde a abertura de {monthLabel(view.from)}, incluindo o primeiro mês.
          {firstPortfolio &&
            firstPortfolio !== first &&
            ` Carteira a partir de ${monthLabel(firstPortfolio.month)}.`}
          {view.base === 'USD'
            ? ' Os índices brasileiros incluem o efeito do câmbio.'
            : ' O S&P 500 inclui o efeito do câmbio.'}
        </p>
        {!hasPortfolio && (
          <p className="hint">
            A série da carteira precisa de preços e custos completos. Abra o resumo mensal para conferir
            as lacunas.
          </p>
        )}
        {hasPortfolio && last?.accumulated === null && (
          <p className="hint">
            O período não tem todos os fechamentos necessários para calcular o acumulado até o fim.
            Confira as pendências mensais.
          </p>
        )}
      </section>
      <section className="card">
        <div className="heading">
          <h2>Patrimônio e proventos</h2>
          <strong className="sensitive">{cash(last?.value)}</strong>
        </div>
        <div className="evChart sensitive">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ left: 0, right: 0, top: 12, bottom: 5 }}>
              {grid}
              {x}
              <YAxis
                yAxisId="wealth"
                width={54}
                tick={axis}
                tickFormatter={(v) => Intl.NumberFormat('pt-BR', { notation: 'compact' }).format(v)}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                yAxisId="income"
                orientation="right"
                width={44}
                tick={{ ...axis, fill: 'var(--gold)' }}
                tickFormatter={(v) => Intl.NumberFormat('pt-BR', { notation: 'compact' }).format(v)}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ fill: 'var(--hover)' }}
                content={({ label }) => tooltip(label, false)}
              />
              <Bar
                isAnimationActive={false}
                yAxisId="wealth"
                dataKey="value"
                fill="var(--blue)"
                fillOpacity={0.82}
                maxBarSize={48}
                radius={[4, 4, 0, 0]}
              />
              <Line
                isAnimationActive={false}
                yAxisId="income"
                dataKey="income"
                stroke="var(--gold)"
                strokeWidth={2.4}
                dot={{ r: 2.8, strokeWidth: 0, fill: 'var(--gold)' }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div className="evLegend">
          <span>
            <i style={{ background: 'var(--blue)' }} />
            Patrimônio · esquerda
          </span>
          <span>
            <i style={{ background: 'var(--gold)' }} />
            Proventos · direita
          </span>
        </div>
        <p className="hint">
          Os dois eixos estão em {view.base}. A linha mostra apenas dividendos e juros registrados, antes
          de taxas e impostos.
        </p>
      </section>
    </div>
  )
}

function IncomeRows({ entries }: { entries: IncomeEntry[] }) {
  const { asset, account, cash, base } = usePortfolio()
  return (
    <div className="evList">
      {entries.map((t) => (
        <div key={t.eventId}>
          <span>
            <b>
              {asset(t.assetId)?.ticker} · {labels[t.type]}
            </b>
            <small>
              {displayDate(t.date)} · {account(t.accountId)?.broker} · {account(t.accountId)?.name}
            </small>
          </span>
          <span className="sensitive">
            {cash(t.amount)}
            {t.currency !== base && (
              <small>
                {money(t.original, t.currency)}
                {t.fx ? ` · Câmbio ${format(t.fx, 8)}` : ' · câmbio pendente'}
              </small>
            )}
          </span>
        </div>
      ))}
    </div>
  )
}
function Income({ view }: { view: Evolution }) {
  const { asset, account, open, cash } = usePortfolio()
  const [which, setWhich] = useState('')
  const [tab, setTab] = useState('paid')
  const entries = view.rows.flatMap((r) => r.entries)
  const ids = [...new Set([...entries, ...view.estimates].map((r) => r.assetId))]
  const selected = ids.includes(which) ? which : ''
  const paid = entries.filter((r) => !selected || r.assetId === selected)
  const expected = view.estimates.filter((r) => !selected || r.assetId === selected)
  const estimatesByCurrency = (['BRL', 'USD'] as const).flatMap((currency) => {
    const group = expected.filter((e) => e.currency === currency)
    return group.length
      ? [money(group.reduce((sum, e) => sum.plus(e.gross), new D('0')).toFixed(), currency)]
      : []
  })
  const total = paid.some((e) => e.amount === null)
    ? null
    : paid.reduce((sum, e) => sum.plus(e.amount ?? '0'), new D(0)).toFixed()
  return (
    <section className="card evIncome">
      <div className="heading">
        <h2>Proventos</h2>
        <div className="actions">
          {!!ids.length && (
            <select
              aria-label="Filtrar proventos por ativo"
              value={selected}
              onChange={(e) => setWhich(e.target.value)}
            >
              <option value="">Todos os ativos</option>
              {ids.map((id) => (
                <option key={id} value={id}>
                  {asset(id)?.ticker} · {asset(id)?.market}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => open('event', { income: true, assetId: selected || undefined })}
          >
            <Plus size={15} />
            Registrar provento
          </button>
        </div>
      </div>
      <div className="evIncomeTop">
        <div>
          <small>
            Recebido bruto · {paid.length} {paid.length === 1 ? 'crédito' : 'créditos'}
          </small>
          <strong className="sensitive">{total === null ? 'Câmbio pendente' : cash(total)}</strong>
        </div>
        <div className="switch">
          <button type="button" aria-pressed={tab === 'paid'} onClick={() => setTab('paid')}>
            Recebidos
          </button>
          <button type="button" aria-pressed={tab === 'estimates'} onClick={() => setTab('estimates')}>
            Estimativas ({expected.length})
          </button>
        </div>
      </div>
      {tab === 'paid' ? (
        paid.length ? (
          <IncomeRows entries={paid.slice().reverse()} />
        ) : (
          <p className="hint">
            Nenhum provento registrado neste período. Confira o extrato e registre os créditos com a data
            do pagamento.
          </p>
        )
      ) : (
        <>
          <p className="hint">
            Estimativa bruta em moeda original: unidades registradas antes da data ex × valor por
            unidade. A data ex não é a data de pagamento. Confira o extrato: os eventos podem já estar
            registrados. Nenhuma estimativa entra nos totais.
          </p>
          {estimatesByCurrency.length > 0 && (
            <div className="evEstimateTotal">
              Estimado no período · <b className="sensitive">{estimatesByCurrency.join(' e ')}</b>
            </div>
          )}
          {!expected.length && (
            <p className="hint">
              Sem anúncios identificados para as posições cobertas. Isso não comprova ausência de
              pagamentos.
            </p>
          )}
          <div className="evList">
            {expected
              .slice()
              .reverse()
              .map((e) => (
                <div key={e.accountId + e.assetId + e.exDate + e.perUnit}>
                  <span>
                    <b>
                      {asset(e.assetId)?.ticker} · Ex em {displayDate(e.exDate)}
                    </b>
                    <small>
                      {account(e.accountId)?.broker} · {account(e.accountId)?.name} · {e.source}
                    </small>
                  </span>
                  <span className="sensitive">
                    {money(e.gross, e.currency)}
                    <small>
                      {format(e.quantity)} × {money(e.perUnit, e.currency, 6)}
                    </small>
                  </span>
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      open('event', { income: true, assetId: e.assetId, accountId: e.accountId })
                    }
                  >
                    Registrar pelo extrato
                  </button>
                </div>
              ))}
          </div>
        </>
      )}
    </section>
  )
}
function Breakdown({ row }: { row: EvolutionMonth }) {
  const { asset, cash, open } = usePortfolio()
  return (
    <div className="evBreakdown">
      {row.issues.map((issue) => (
        <p key={issue} className="warn">
          {issue}
        </p>
      ))}
      <div className="pair">
        <div>
          <h3>Composição do patrimônio</h3>
          {row.holdings.map((h) => (
            <div className="evHolding" key={h.assetId}>
              <span>
                <a href={`#ativo/${h.assetId}`} className="link">
                  {asset(h.assetId)?.ticker}
                </a>
                <small>
                  {h.date ? `${displayDate(h.date)} · ` : ''}
                  {h.source}
                </small>
              </span>
              <span className="sensitive">
                {cash(h.value)}
                <small>
                  {format(h.quantity)} × {cash(h.price, 6)}
                </small>
              </span>
              {h.price === null && (
                <button
                  type="button"
                  className="link"
                  onClick={() => open('price', { assetId: h.assetId, month: row.month })}
                >
                  Informar cotação
                </button>
              )}
            </div>
          ))}
          {!row.holdings.length && <p className="hint">Sem posições no encerramento.</p>}
        </div>
        <div>
          <h3>Resultado do mês</h3>
          <Facts
            rows={[
              ['Base de cálculo', cash(row.basis)],
              ['Resultado financeiro', cash(row.result)],
              ['Variação mensal', variation(row.monthly)],
            ]}
          />
          <h3>Proventos registrados</h3>
          {row.entries.length ? (
            <IncomeRows entries={row.entries} />
          ) : (
            <p className="hint">Sem créditos registrados.</p>
          )}
        </div>
      </div>
    </div>
  )
}
function MonthlyTable({ view }: { view: Evolution }) {
  const { cash } = usePortfolio()
  const [expanded, setExpanded] = useState('')
  return (
    <section className="card tableCard evTable">
      <div className="heading">
        <h2>Resumo mensal</h2>
        <button
          type="button"
          className="btn"
          onClick={() =>
            download(
              `evolucao-${view.from}-${view.to}-${view.base}.csv`,
              csv(view),
              'text/csv;charset=utf-8',
            )
          }
        >
          <Download size={15} />
          Exportar CSV
        </button>
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {[
                'Mês',
                'Mensal',
                'Acumulado',
                'Patrimônio',
                'Compras',
                'Vendas',
                'Realizado',
                'Proventos',
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.rows.map((r) => (
              <Fragment key={r.month}>
                <tr>
                  <td>
                    <button
                      type="button"
                      className="link"
                      aria-expanded={expanded === r.month}
                      onClick={() => setExpanded(expanded === r.month ? '' : r.month)}
                    >
                      <ChevronDown size={14} />
                      {monthLabel(r.month)}
                      {r.issues.length > 0 && <Info size={13} className="warn" />}
                    </button>
                  </td>
                  <td className={`sensitive ${tone(r.monthly)}`}>{variation(r.monthly)}</td>
                  <td className={`sensitive ${tone(r.accumulated)}`}>{variation(r.accumulated)}</td>
                  <td className="sensitive">{cash(r.value)}</td>
                  <td className="sensitive">{cash(r.purchases)}</td>
                  <td className="sensitive">{cash(r.sales)}</td>
                  <td className={`sensitive ${tone(r.realized)}`}>{cash(r.realized)}</td>
                  <td className="sensitive">{cash(r.income)}</td>
                </tr>
                {expanded === r.month && (
                  <tr>
                    <td colSpan={8}>
                      <Breakdown row={r} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">
        Abra um mês para conferir as posições, cotações e os créditos. O traço indica um dado ausente ou
        percentual sem base de cálculo.
      </p>
    </section>
  )
}
export function EvolutionPanel({ full = false }: { full?: boolean }) {
  const { base, email, go } = usePortfolio()
  const current = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' })
    .format(new Date())
    .slice(0, 7)
  const [period, setPeriod] = useState(() => sessionStorage.getItem('evPeriod') ?? '12')
  const periods = [3, 6, 12, 24, 36]
    .map((n) => [String(n), `Últimos ${n} meses`])
    .concat(
      Array.from({ length: 5 }, (_, i) => {
        const year = String(parseInt(current, 10) - i)
        return [year, year]
      }),
    )
  const { from, to } = range(periods.some(([key]) => period === key) ? period : '12', current)
  const {
    data: view,
    error,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ['evolution', email, base, from, to],
    queryFn: () => request<Evolution>(`evolution?base=${base}&from=${from}&to=${to}`),
    retry: false,
    staleTime: 60000,
    gcTime: 0,
    refetchInterval: 300000,
  })
  return (
    <div className="evolution">
      <div className="heading">
        <div>
          <h2>Evolução da carteira</h2>
          <small>
            {monthLabel(from)} a {monthLabel(to)} · {base}
            {to === current ? ' · mês atual parcial' : ''}
          </small>
        </div>
        <div className="actions">
          <select
            value={period}
            aria-label="Período da evolução"
            onChange={(e) => {
              sessionStorage.setItem('evPeriod', e.target.value)
              setPeriod(e.target.value)
            }}
          >
            {periods.map(([v, n]) => (
              <option key={v} value={v}>
                {n}
              </option>
            ))}
          </select>
          <button
            className="icon"
            type="button"
            aria-label="Atualizar evolução"
            onClick={() => refetch()}
            disabled={isFetching}
          >
            <RefreshCw size={16} className={isFetching ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>
      {error ? (
        <Empty>
          {error.message}
          <button type="button" className="btn" onClick={() => refetch()}>
            Tentar novamente
          </button>
        </Empty>
      ) : view ? (
        <>
          <Charts view={view} />
          {full ? (
            <MonthlyTable view={view} />
          ) : (
            <button className="link" type="button" onClick={() => go('resultados')}>
              Ver resumo mensal e exportar CSV →
            </button>
          )}
          <Income view={view} />
          <details className="evMethod">
            <summary>
              Como ler a evolução e as fontes{view.warnings.length ? ' · fontes com pendências' : ''}
            </summary>
            {view.warnings.map((w) => (
              <p className="warn" key={w}>
                {w}
              </p>
            ))}
            <p>
              Fechamentos pelo último preço disponível em cada mês, sem levar preços atuais para o
              passado. Referências: cotações manuais, Yahoo Finance, CoinGecko e PTAX do Banco Central.
              Na falta de câmbio registrado, a conversão usa a última PTAX publicada até o instante da
              operação ou cotação. Consulte a data na linha de cada mês.
            </p>
            <p>
              Variação mensal: resultado do mês dividido pelo patrimônio no fechamento anterior mais
              entradas brutas. O gráfico parte de 0% antes do primeiro mês e acumula cada variação
              mensal, inclusive a primeira. Não é o percentual simples do topo, nem o TWR. Sem
              fechamento, não se inventa uma rentabilidade para atravessar a lacuna.
            </p>
            <p>
              Comparação em {base} com conversão pela PTAX de fim de mês quando necessária. IBOV, IFIX e
              IDIV: B3. CDI e IPCA: BCB/SGS (4391 e 433). S&amp;P 500: Yahoo Finance, índice de preços.
              Toque nas legendas para ocultar ou reexibir séries.
            </p>
            <p>
              Compras e vendas incluem as pernas das permutas. Realizado é o resultado das baixas,
              inclusive parciais. Os proventos brutos já participam do resultado e só afetam o saldo de
              caixa quando a liquidação foi vinculada.
            </p>
          </details>
        </>
      ) : (
        <section className="card empty" role="status">
          Conferindo cotações, índices e proventos…
        </section>
      )}
    </div>
  )
}
