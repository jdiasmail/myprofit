import type { Exposure, Position } from '@carteira/domain/types'
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import {
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  CircleAlert,
  Info,
  Layers,
  type LucideIcon,
  TrendingDown,
  TrendingUp,
  Wallet,
} from 'lucide-react'
import { type ReactNode, useId, useMemo, useState } from 'react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { EvolutionPanel } from './evolution'
import { PtaxSummary } from './ptax'
import {
  AssetIcon,
  AssetLabel,
  CardTitle,
  D,
  date,
  Empty,
  Facts,
  format,
  pct,
  tone,
  usePortfolio,
} from './ui'

const palette = ['var(--mint)', 'var(--blue)', 'var(--gold)', '#b295f8', '#ed7f9c', '#74b3bc']
function Ring({ parts, assetId }: { parts: { label: string; amount: string }[]; assetId?: string }) {
  const { asset } = usePortfolio()
  const total = parts.reduce((s, p) => s.plus(p.amount), new D(0))
  let offset = 0
  return (
    <div className="allocationRing">
      <svg viewBox="0 0 160 160" aria-hidden="true">
        <circle cx="80" cy="80" r="68" stroke="var(--bar)" fill="none" strokeWidth="19" />
        {parts.map(({ label, amount }, i) => {
          const fraction = total.gt(0) ? new D(amount).div(total).times(100).toNumber() : 0
          const start = offset
          offset += fraction
          const span = parts.length === 1 ? fraction : Math.max(fraction - 0.75, 0)
          return (
            <circle
              key={label}
              cx="80"
              cy="80"
              r="68"
              fill="none"
              stroke={palette[i % palette.length]}
              strokeWidth="19"
              pathLength="100"
              transform="rotate(-90 80 80)"
              strokeDasharray={`${span} ${100 - span}`}
              strokeDashoffset={-start}
            />
          )
        })}
      </svg>
      {assetId ? <AssetIcon item={asset(assetId)} /> : <Layers size={25} />}
    </div>
  )
}
export function Change({ ratio }: { ratio: string | null }) {
  if (ratio == null) return <span className="change muted">—</span>
  const value = new D(ratio)
  const direction = tone(ratio)
  const sign = value.gt(0) ? '+' : value.lt(0) ? '−' : ''
  const magnitude = value.abs().toFixed()
  const text =
    !value.isZero() && value.abs().lt('0.00005')
      ? `${format(value.abs().mul(100).toFixed(), -value.e - 2)}%`
      : pct(magnitude)
  return (
    <span className={`change ${direction}`}>
      {sign}
      {text}
    </span>
  )
}

function ResultInfo({ label, children }: { label: string; children: ReactNode }) {
  const id = useId()
  return (
    <>
      <button
        type="button"
        className="icon resultInfo"
        popoverTarget={id}
        aria-label={`Como calculamos: ${label}`}
      >
        <Info size={16} />
      </button>
      <div id={id} popover="auto" className="card resultPopover">
        <div className="heading">
          <h2>{label}</h2>
          <button type="button" className="link" popoverTarget={id} popoverTargetAction="hide">
            Fechar
          </button>
        </div>
        {children}
      </div>
    </>
  )
}

function Stat({
  label,
  value,
  Icon,
  detail,
  style = '',
  explanation,
}: {
  label: string
  value: string
  Icon?: LucideIcon
  detail?: ReactNode
  explanation?: ReactNode
  style?: string
}) {
  return (
    <div className="card stat">
      <div>
        <span>
          {label.startsWith('Resultado ') ? (
            <>
              <span className="statPrefix">Resultado </span>
              {label.slice(10)}
            </>
          ) : (
            label
          )}
        </span>
        {explanation ? <ResultInfo label={label}>{explanation}</ResultInfo> : Icon && <Icon size={17} />}
      </div>
      <strong className={`sensitive ${style}`}>{value}</strong>
      {detail && <small className="sensitive">{detail}</small>}
    </div>
  )
}
export function Alert() {
  const { issues, go } = usePortfolio()
  if (!issues.length) return null
  return (
    <button type="button" className="alert" onClick={() => go('conciliacao')}>
      <CircleAlert size={19} />
      <span>
        <strong>Conciliação necessária</strong>
        <span>{issues[0].message}</span>
      </span>
      <b>
        Revisar <ArrowRight size={15} />
      </b>
    </button>
  )
}
function ExposureSummary({
  item,
  detail = false,
  select,
}: {
  item: Exposure
  detail?: boolean
  select?: (id: string) => void
}) {
  const { asset, cash, go, issues, positions, holdings, exposures } = usePortfolio()
  const hasNegative = !new D(item.positiveQuantity).eq(item.quantity)
  const target = asset(item.assetId)
  const [positive, setPositive] = useState(false)
  const adjusted = hasNegative && positive
  const quantity = adjusted ? item.positiveQuantity : item.quantity
  const parts = item.components
    .map((c) => ({
      amount: adjusted ? c.positiveQuantity : c.quantity,
      label:
        c.assetId === item.assetId
          ? `${target?.ticker} direto`
          : (asset(c.assetId)?.ticker ?? c.assetId),
      id: c.assetId,
    }))
    .filter((p) => !new D(p.amount).isZero())
    .sort((a, b) => (a.id === item.assetId ? -1 : b.id === item.assetId ? 1 : 0))
  const chartable = parts.every((p) => new D(p.amount).gt(0)) && new D(quantity).gt(0)
  const pending = issues.some((i) => parts.some((p) => p.id === i.assetId))
  const equivalents = detail
    ? parts.flatMap((part) => {
        const effective = new Map<string, (typeof holdings)[number]>()
        for (const h of holdings) {
          if (h.fundId !== part.id) continue
          const prev = effective.get(h.underlyingId)
          if (!prev || Date.parse(h.at) >= Date.parse(prev.at)) effective.set(h.underlyingId, h)
        }
        const active = Array.from(effective.values()).filter((h) => !new D(h.value).isZero())
        const h = active[0]
        const p = positions.find((p) => p.assetId === part.id)
        if (
          !p ||
          active.length !== 1 ||
          h.underlyingId !== item.assetId ||
          h.mode !== 'UNITS' ||
          !new D(h.value).gt(0)
        )
          return []
        return [
          {
            id: part.id,
            label: part.label,
            ratio: h.value,
            average: p.average === null ? null : new D(p.average).div(h.value).toString(),
            breakEven: p.breakEven === null ? null : new D(p.breakEven).div(h.value).toString(),
          },
        ]
      })
    : []
  return (
    <section className="card exposure">
      <CardTitle title={detail ? `${target?.name} · ${target?.ticker}` : 'Exposição econômica'}>
        {select && exposures.length > 1 ? (
          <select
            aria-label="Ativo da exposição"
            value={item.assetId}
            onChange={(e) => select(e.target.value)}
          >
            {exposures.map((x) => (
              <option key={x.assetId} value={x.assetId}>
                {asset(x.assetId)?.ticker} · {asset(x.assetId)?.market}
              </option>
            ))}
          </select>
        ) : (
          !detail && (
            <button type="button" className="link" onClick={() => go('exposicao')}>
              Detalhes <ArrowUpRight size={15} />
            </button>
          )
        )}
      </CardTitle>
      <div className="exposureBody">
        <div className="exposureValues">
          <p className="muted">{target?.name} consolidado</p>
          <div className="big sensitive">
            {format(quantity)} <span>{target?.ticker}</span>
          </div>
          {hasNegative && (
            <select
              className="scenario"
              value={adjusted ? 'positive' : 'all'}
              aria-label="Cenário de exposição"
              onChange={(e) => setPositive(e.target.value === 'positive')}
            >
              <option value="all">Saldo registrado</option>
              <option value="positive">Simulação: só saldos positivos</option>
            </select>
          )}
          <div className="legend">
            {parts.map((p, i) => (
              <div key={p.id}>
                <span className="dot" style={{ background: palette[i % palette.length] }} />
                {p.label}
                <strong className="sensitive">
                  {chartable ? pct(new D(p.amount).div(quantity).toString()) : format(p.amount)}
                </strong>
              </div>
            ))}
          </div>
        </div>
        {chartable && <Ring parts={parts} assetId={item.assetId} />}
      </div>
      {detail && (
        <>
          {hasNegative && (
            <p className="hint">
              Saldo registrado:{' '}
              <span className="sensitive">
                {format(item.quantity)} {target?.ticker}
              </span>
              . A simulação exclui saldos negativos, sem alterar os registros nem recalcular custos.
            </p>
          )}
          <Facts
            rows={[
              ...parts.map((p): [string, string] => [p.label, `${format(p.amount)} ${target?.ticker}`]),
              ['Custo consolidado', cash(item.cost)],
              ['Preço médio equivalente', cash(item.average)],
              ['Equilíbrio histórico', hasNegative ? 'Pendente de auditoria' : cash(item.breakEven)],
              ['Realizado', cash(item.realized)],
              ['Valor negociado', cash(item.marketValue)],
              ['NAV', cash(item.nav)],
              ['Valor subjacente', cash(item.underlyingValue)],
              ['Participação', pct(item.weight)],
            ]}
          />
          {pending && <p className="warn">Dados sujeitos a conciliação.</p>}
          {equivalents.map((x) => (
            <div className="equivalence" key={x.id}>
              <h2>
                {x.label} em {target?.ticker}
              </h2>
              <Facts
                rows={[
                  ['Unidades por cota', format(x.ratio)],
                  [`Preço médio por ${target?.ticker}`, cash(x.average)],
                  [`Equilíbrio por ${target?.ticker}`, cash(x.breakEven)],
                ]}
              />
            </div>
          ))}
        </>
      )}
    </section>
  )
}
function Prices({ item }: { item: Position }) {
  const { asset, cash, go } = usePortfolio()
  const bars: [string, string | null, string][] = [
    ['Médio contábil', item.average, 'var(--mint)'],
    ['Equilíbrio histórico', item.breakEven, 'var(--blue)'],
    ['Médio de compra', item.historicalBuy, 'var(--purple)'],
  ]
  const max = D.max(1, ...bars.map(([, v]) => new D(v ?? 0).abs()))
  return (
    <section className="card reference">
      <CardTitle title="Preços de referência">
        <button type="button" className="chip" onClick={() => go(`ativo/${item.assetId}`)}>
          {asset(item.assetId)?.ticker} <ChevronRight size={14} />
        </button>
      </CardTitle>
      <div className="bars">
        {bars.map(([title, value, color]) => (
          <div key={title}>
            <div className="row">
              <span>{title}</span>
              <strong className="sensitive">{cash(value, 4)}</strong>
            </div>
            <div className="track">
              <div
                className="sensitive"
                style={{
                  background: color,
                  width: `${new D(value ?? 0).abs().div(max).times(100).toString()}%`,
                }}
              />
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
export function Positions({ short = false, id }: { short?: boolean; id?: string }) {
  const { positions, byAccount, account, cash, go, asset, issues } = usePortfolio()
  const deficits = new Set(issues.filter((i) => i.code === 'NEGATIVE_BALANCE').map((i) => i.assetId))
  const unreliable = (p: Position) => (p.accountId ? new D(p.quantity).lt(0) : deficits.has(p.assetId))
  const [individual, setIndividual] = useState(!!id)
  const source = individual ? byAccount : positions
  const data = useMemo(() => (id ? source.filter((p) => p.assetId === id) : source), [source, id])
  const cols: ColumnDef<Position>[] = [
    {
      header: 'Ativo',
      cell: ({ row }) => (
        <a href={`#ativo/${row.original.assetId}`}>
          <AssetLabel id={row.original.assetId} />
        </a>
      ),
    },
    ...(individual
      ? [
          {
            header: 'Corretora',
            cell: ({ row }: { row: { original: Position } }) => {
              const linkedAccount = account(row.original.accountId)
              if (!linkedAccount) return '—'
              return (
                <>
                  {linkedAccount.broker}
                  <br />
                  <small>Conta: {linkedAccount.name}</small>
                </>
              )
            },
          },
        ]
      : []),
    {
      header: 'Quantidade',
      cell: ({ row }) => (
        <span className={new D(row.original.quantity).lt(0) ? 'negative' : ''}>
          {format(row.original.quantity)}
        </span>
      ),
    },
    { header: 'Preço médio', cell: ({ row }) => cash(row.original.average, 4) },
    {
      header: 'Cotação atual',
      cell: ({ row }) => {
        const price = row.original.price
        // Preserve quatro dígitos significativos mesmo em cotações abaixo de um centavo.
        const decimals = price ? Math.max(4, 3 - new D(price).e) : 4
        return cash(price, decimals)
      },
    },
    { header: 'Custo contábil', cell: ({ row }) => cash(row.original.cost) },
    { header: 'Equilíbrio', cell: ({ row }) => cash(row.original.breakEven, 4) },
    {
      header: 'Realizado',
      cell: ({ row }) => (
        <span className={tone(row.original.realized)}>{cash(row.original.realized)}</span>
      ),
    },
  ]
  cols.splice(
    individual ? 2 : 1,
    0,
    ...(['unrealized', 'result'] as const).map(
      (key): ColumnDef<Position> => ({
        header: key === 'unrealized' ? 'Em aberto' : 'Acumulado',
        cell: ({ row }) => {
          const p = row.original
          if (unreliable(p) || p[key] === null) return '—'
          return (
            <div className="positionChange">
              <span className={tone(p[key])}>{cash(p[key])}</span>
              <Change ratio={key === 'unrealized' ? p.unrealizedRatio : p.resultRatio} />
            </div>
          )
        },
      }),
    ),
    { header: 'Valor atual', cell: ({ row }) => cash(row.original.marketValue) },
  )
  const table = useReactTable({
    data,
    columns: cols,
    getCoreRowModel: getCoreRowModel(),
    autoResetPageIndex: false,
  })
  return (
    <section className={`card tableCard positionsCard${short ? ' positionsPreview' : ''}`}>
      <CardTitle
        title={id ? 'Posições por conta' : 'Posições da carteira'}
        action={short ? ['Ver carteira', 'carteira'] : undefined}
      >
        <ResultInfo label="Resultados das posições">
          <p>
            <b>Em aberto</b> compara o valor atual com o custo das unidades que ainda estão na carteira.
            O percentual usa esse mesmo custo, não a cotação de ontem.
          </p>
          <p>
            <b>Acumulado</b> soma o resultado em aberto, os ganhos ou perdas já realizados e as receitas,
            descontando despesas e impostos registrados. Inclui os ciclos anteriores do ativo. O
            percentual usa o custo histórico das unidades atuais e das que já saíram. Nas transferências,
            o custo acompanha as unidades.
          </p>
          <p>
            O traço indica dados insuficientes ou percentual sem base positiva. Uma posição encerrada
            mantém seu resultado acumulado.
          </p>
        </ResultInfo>
        {!short && !id && (
          <div className="switch">
            <button type="button" aria-pressed={!individual} onClick={() => setIndividual(false)}>
              Consolidado
            </button>
            <button type="button" aria-pressed={individual} onClick={() => setIndividual(true)}>
              Por conta
            </button>
          </div>
        )}
      </CardTitle>
      {!data.length ? (
        <Empty>Nenhuma posição registrada.</Empty>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              {table.getHeaderGroups().map((g) => (
                <tr key={g.id}>
                  {g.headers.map((h) => (
                    <th key={h.id}>{flexRender(h.column.columnDef.header, h.getContext())}</th>
                  ))}
                  <th aria-label="Abrir" />
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row) => (
                <tr key={row.id}>
                  {row.getVisibleCells().map((cell, i) => (
                    <td className={i > 0 ? 'sensitive' : ''} key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                  <td>
                    <button
                      className="icon"
                      type="button"
                      aria-label={`Ver ${asset(row.original.assetId)?.ticker}`}
                      onClick={() => go(`ativo/${row.original.assetId}`)}
                    >
                      <ChevronRight size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
export function Exposures() {
  const { exposures } = usePortfolio()
  return (
    <>
      <Alert />
      <div className="pair">
        {exposures.map((item) => (
          <ExposureSummary key={item.assetId} item={item} detail />
        ))}
      </div>
      {!exposures.length && <Empty>Registre posições e composições para calcular a exposição.</Empty>}
    </>
  )
}

function HistoryChart() {
  const { history, demo, cash } = usePortfolio()
  const points = history.map((p) => ({
    at: date(p.at),
    Patrimônio: p.value === null ? null : new D(p.value).toNumber(),
    Aportes: p.contributions === null ? null : new D(p.contributions).toNumber(),
  }))
  return (
    <section className="card">
      <CardTitle title="Patrimônio e aportes · histórico manual" />
      {demo || points.filter((p) => p.Patrimônio !== null).length < 2 ? (
        <Empty>São necessárias cotações e pelo menos duas avaliações históricas.</Empty>
      ) : (
        <div className="chart sensitive">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis dataKey="at" minTickGap={40} />
              <YAxis width={70} />
              <Tooltip
                formatter={(value) => cash(String(value))}
                contentStyle={{ background: 'var(--panel)', borderColor: 'var(--border)' }}
              />
              <Area
                isAnimationActive={false}
                dataKey="Patrimônio"
                stroke="var(--mint)"
                fill="var(--tint)"
                strokeWidth={2}
              />
              <Area
                isAnimationActive={false}
                dataKey="Aportes"
                stroke="var(--blue)"
                fill="none"
                strokeDasharray="4 4"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  )
}
function Distribution() {
  const { byAccount, account, asset, cash } = usePortfolio()
  const [field, setField] = useState('Classe')
  const total = new D(0)
  const map = new Map<string, InstanceType<typeof D>>()
  for (const p of byAccount) {
    const item = asset(p.assetId)
    const label =
      (
        {
          Classe: item?.kind,
          Corretora: account(p.accountId)?.broker,
          Moeda: item?.currency,
          Mercado: item?.market,
        } as Record<string, string | undefined>
      )[field] ?? 'Não identificado'
    if (p.marketValue && new D(p.marketValue).gt(0))
      map.set(label, (map.get(label) ?? total).plus(p.marketValue))
  }
  const parts = Array.from(map, ([label, v]) => ({ label, amount: v.toString() }))
  return (
    <section className="card">
      <CardTitle title="Distribuição">
        <select aria-label="Distribuição por" value={field} onChange={(e) => setField(e.target.value)}>
          {['Classe', 'Corretora', 'Moeda', 'Mercado'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </CardTitle>
      {!parts.length ? (
        <Empty>Sem posições avaliadas.</Empty>
      ) : (
        <>
          <div className="exposureBody">
            <div className="legend">
              {parts.map((p, i) => (
                <div key={p.label}>
                  <span className="dot" style={{ background: palette[i % palette.length] }} />
                  {p.label}
                  <strong className="sensitive">{cash(p.amount)}</strong>
                </div>
              ))}
            </div>
            <Ring parts={parts} />
          </div>
          <small>Somente posições positivas com cotação disponível.</small>
        </>
      )}
    </section>
  )
}
export function Performance() {
  const { totals: t, performance: p, cash, demo } = usePortfolio()
  return (
    <>
      <Alert />
      {!demo && <EvolutionPanel full />}
      <HistoryChart />
      <div className="pair">
        <section className="card">
          <CardTitle title="Resultados" />
          <Facts
            rows={[
              ['Patrimônio', cash(t.marketValue)],
              ['Aportes líquidos', cash(t.contributions)],
              ['Capital líquido negociado', cash(t.net)],
              ['Realizado', cash(t.realized)],
              ['Em aberto', cash(t.unrealized)],
              ['Receitas', cash(t.income)],
              ['Despesas', cash(t.expenses)],
              ['Impostos', cash(t.tax)],
              ['Acumulado', cash(t.result)],
              ['Entradas brutas', cash(t.grossInputs)],
              ['Acumulado sobre entradas', <Change key="accumulated" ratio={t.resultRatio} />],
              ['Em aberto sobre custo', <Change key="open" ratio={t.unrealizedRatio} />],
            ]}
          />
        </section>
        <section className="card">
          <CardTitle title="Rentabilidade e risco" />
          <Facts
            rows={[
              ['Nominal', pct(p.nominal)],
              ['TWR', pct(p.twr)],
              ['MWR / XIRR', pct(p.xirr)],
              ['CAGR', pct(p.cagr)],
              ['Drawdown', pct(p.drawdown)],
              ['Drawdown máximo', pct(p.maxDrawdown)],
              ['Volatilidade', pct(p.volatility)],
              ['Sharpe', format(p.sharpe, 3)],
            ]}
          />
          <small>“—” indica dados insuficientes ou métrica não aplicável.</small>
          <p className="hint">
            A rentabilidade requer fluxos externos, cotações completas e liquidação das negociações em
            caixa. Compras e vendas não são aportes nem retiradas.
          </p>
        </section>
      </div>
    </>
  )
}
export function Dashboard() {
  const {
    demo,
    positions,
    exposures,
    cash,
    totals,
    assets,
    accounts,
    events,
    open,
    byAccount,
    displayFx,
  } = usePortfolio()
  const hasDeficit = byAccount.some((p) => new D(p.quantity).lt(0))
  const [chosen, setChosen] = useState('')
  const exposure =
    exposures.find((e) => e.assetId === chosen) ??
    exposures.find((e) => e.components.length > 1) ??
    exposures[0]
  const reference = positions.find((p) => p.assetId === exposure?.assetId) ?? positions[0]
  if (!demo && !events.length)
    return (
      <>
        <section className="card welcome">
          <Wallet size={34} />
          <h2>Comece sua carteira</h2>
          <p>Cadastre a conta da corretora e o ativo antes de lançar sua primeira operação.</p>
          <div className="actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => open(!accounts.length ? 'account' : !assets.length ? 'asset' : 'event')}
            >
              {!accounts.length
                ? 'Cadastrar conta'
                : !assets.length
                  ? 'Cadastrar ativo'
                  : 'Registrar operação'}{' '}
              <ArrowRight size={16} />
            </button>
          </div>
        </section>
        <PtaxSummary />
      </>
    )
  return (
    <>
      {demo && (
        <p className="hint">
          Ativos sorteados, operações e preços fictícios. Nada é salvo na sua conta.
        </p>
      )}
      <div className="stats portfolioStats">
        <Stat
          label="Patrimônio"
          value={cash(totals.marketValue)}
          Icon={Wallet}
          detail={
            <>
              <span>Aportes: {cash(totals.contributions)}</span>
              <br />
              <span>Negociado: {cash(totals.net)}</span>
            </>
          }
        />
        <Stat
          label="Resultado acumulado"
          value={cash(hasDeficit ? null : totals.result)}
          style={hasDeficit ? '' : tone(totals.result)}
          detail={
            <>
              <Change ratio={totals.resultRatio} /> sobre entradas
            </>
          }
          explanation={
            <>
              <p>
                Ganho ou perda no histórico registrado, incluindo posições encerradas. Aportes e
                retiradas não são ganhos nem perdas.
              </p>
              <Facts
                rows={[
                  ['Realizado', cash(totals.realized)],
                  ['Em aberto', cash(hasDeficit ? null : totals.unrealized)],
                  ['Receitas', cash(totals.income)],
                  ['Despesas', cash(totals.expenses)],
                  ['Impostos', cash(totals.tax)],
                  ['Resultado acumulado', cash(hasDeficit ? null : totals.result)],
                  ['Entradas brutas', cash(totals.grossInputs)],
                  ['Resultado sobre entradas', <Change key="ratio" ratio={totals.resultRatio} />],
                ]}
              />
              <p>
                Entradas: aportes, custo de abertura, compras sem caixa vinculado e desembolsos de
                exercício. Reinvestimentos sem vínculo contam novamente. Vendas e retiradas não reduzem
                essa base.
              </p>
              <p>
                É uma comparação simples, não anualizada. Para o retorno ajustado pelos fluxos, veja
                Rentabilidade. Sem base positiva, com ajustes ou dados incompletos, o percentual fica
                indisponível.
              </p>
            </>
          }
        />
        <Stat
          label="Resultado em aberto"
          value={cash(hasDeficit ? null : totals.unrealized)}
          style={hasDeficit ? '' : tone(totals.unrealized)}
          detail={
            <>
              <Change ratio={totals.unrealizedRatio} /> sobre o custo
            </>
          }
          explanation={
            <>
              <p>
                Variação desde a aquisição das unidades que permanecem na carteira, incluindo o caixa. O
                percentual divide a diferença pelo custo total dessas unidades, sem fazer média dos
                percentuais individuais.
              </p>
              <Facts
                rows={[
                  ['Valor atual', cash(totals.marketValue)],
                  ['Custo em aberto', cash(totals.openCost)],
                  ['Diferença', cash(hasDeficit ? null : totals.unrealized)],
                  ['Variação', <Change key="ratio" ratio={totals.unrealizedRatio} />],
                ]}
              />
              <p>
                Sem custo positivo ou com cotações ou saldos pendentes, não há percentual calculável.
              </p>
            </>
          }
        />
        <Stat
          label="Resultado realizado"
          value={cash(totals.realized)}
          Icon={tone(totals.realized) === 'negative' ? TrendingDown : TrendingUp}
          style={tone(totals.realized)}
          detail={`Receitas: ${cash(totals.income)}`}
        />
      </div>
      {!demo && displayFx && Object.keys(displayFx).length > 0 && (
        <p className="hint">
          Valores sem câmbio registrado usam a PTAX disponível na data e hora de cada operação ou
          cotação. Essa conversão não altera os lançamentos.{' '}
          <a className="link" href="#mercado">
            Ver câmbio
          </a>
        </p>
      )}
      <Alert />
      <Positions short />
      {!demo && (
        <>
          <EvolutionPanel />
          <PtaxSummary />
          <div className="pair hero">
            <HistoryChart />
            <Distribution />
          </div>
        </>
      )}
      {exposure && (
        <div className="pair hero">
          <ExposureSummary key={exposure.assetId} item={exposure} select={setChosen} />
          {reference && <Prices item={reference} />}
        </div>
      )}
      {demo && <Distribution />}
    </>
  )
}
