import { type Issue, type Position, settlementCurrency } from '@carteira/domain/types'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Plus, ShieldCheck } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { CatalogCoverage, CatalogQuote, CatalogSearch } from './catalog'
import { ClosePanel, useClosings } from './closings'
import { Alert, Change, Positions } from './dashboard'
import { DecimalInput } from './form-controls'
import { PtaxMarket, PtaxProvenance, readPtax } from './ptax'
import {
  AssetLabel,
  CardTitle,
  D,
  date,
  Empty,
  Facts,
  format,
  labels,
  money,
  pct,
  request,
  tone,
  usePortfolio,
} from './ui'

function Table({
  title,
  headers,
  rows,
  children,
}: {
  title: string
  headers: string[]
  rows: { key: string; cells: ReactNode[] }[]
  children?: ReactNode
}) {
  return (
    <section className="card tableCard">
      <CardTitle title={title}>{children}</CardTitle>
      {!rows.length ? (
        <Empty>Nenhum registro.</Empty>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {headers.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ key, cells }) => (
                <tr key={key}>
                  {cells.map((c, i) => (
                    <td key={headers[i]}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
export function Catalog() {
  const { assets, accounts, demo, open } = usePortfolio()
  return (
    <>
      {!demo && (
        <section className="card stack">
          <CardTitle title="Catálogo global" />
          <CatalogSearch />
          <CatalogCoverage />
        </section>
      )}
      <Table
        title="Ativos"
        headers={['Ativo', 'Classe', 'Mercado', 'Moeda', 'ISIN']}
        rows={assets.map((a) => ({
          key: a.id,
          cells: [
            <a href={`#ativo/${a.id}`} key={a.id}>
              <AssetLabel id={a.id} />
            </a>,
            a.kind,
            a.market,
            a.currency,
            a.identifiers?.ISIN ?? '—',
          ],
        }))}
      />
      <Table
        title="Contas"
        headers={demo ? ['Conta', 'Corretora'] : ['Conta', 'Corretora', 'Ações']}
        rows={accounts.map((a) => ({
          key: a.id,
          cells: demo
            ? [a.name, a.broker]
            : [
                a.name,
                a.broker,
                <button
                  key="rename"
                  type="button"
                  className="link"
                  aria-label={`Renomear conta ${a.name} · ${a.broker}`}
                  onClick={() => open('rename-account', { accountId: a.id })}
                >
                  Renomear
                </button>,
              ],
        }))}
      />
    </>
  )
}
export function Market() {
  const { asset, prices, holdings, demo, base, displayFx } = usePortfolio()
  return (
    <>
      {!demo && <AutomaticMarket />}
      {!demo && <PtaxMarket />}
      <Table
        title={demo ? 'Cotações simuladas' : 'Cotações manuais'}
        headers={['Ativo', 'Referência', 'Preço', 'Câmbio', 'Tipo', 'Qualidade', 'Fonte']}
        rows={prices.map((p, i) => ({
          key: p.assetId + p.at + i,
          cells: [
            asset(p.assetId)?.ticker,
            demo ? 'Ilustrativa' : new Date(p.at).toLocaleString('pt-BR'),
            money(p.price, p.currency, 6),
            <span key={p.assetId + p.at}>
              {format(p.fx)}
              {!p.fx && p.currency !== base && displayFx?.[p.at] && (
                <small>
                  {' '}
                  · Referência visual: {format(displayFx[p.at].brlPerUsd)}{' '}
                  <PtaxProvenance reference={displayFx[p.at]} />
                </small>
              )}
              {p.fxReference && (
                <>
                  <br />
                  <small>
                    <PtaxProvenance reference={p.fxReference} />
                  </small>
                </>
              )}
            </span>,
            p.kind === 'NAV' ? 'NAV' : 'Mercado',
            demo ? 'Simulada' : p.quality === 'ESTIMATED' ? 'Estimativa' : 'Confirmada',
            p.source,
          ],
        }))}
      />
      <Table
        title="Composições"
        headers={['Fundo', 'Subjacente', 'Referência', 'Método', 'Relação', 'Fonte']}
        rows={holdings.map((h, i) => ({
          key: h.fundId + h.at + i,
          cells: [
            asset(h.fundId)?.ticker,
            asset(h.underlyingId)?.ticker,
            demo ? 'Ilustrativa' : date(h.at),
            { WEIGHT: 'Peso', UNITS: 'Unidades por cota', DELTA: 'Delta' }[h.mode],
            h.mode === 'WEIGHT' ? pct(h.value) : format(h.value),
            h.source,
          ],
        }))}
      />
    </>
  )
}
export function Transactions({ id }: { id?: string }) {
  const { events, account, asset, trades, open, demo, cash, base, displayFx } = usePortfolio()
  const [filter, setFilter] = useState('')
  const [period, setPeriod] = useState('')
  const byEvent = new Map<string, typeof trades>()
  for (const trade of trades) {
    const legs = byEvent.get(trade.eventId) ?? []
    legs.push(trade)
    byEvent.set(trade.eventId, legs)
  }
  const visible = events.filter(
    (e) =>
      (!id ||
        e.assetId === id ||
        e.toAssetId === id ||
        e.feeAssetId === id ||
        e.metadata?.cashAssetId === id) &&
      (!period || e.at.startsWith(period)) &&
      [
        asset(e.assetId)?.ticker,
        asset(e.toAssetId)?.ticker,
        asset(e.feeAssetId)?.ticker,
        asset(e.metadata?.cashAssetId)?.ticker,
        account(e.accountId)?.name,
        account(e.toAccountId)?.name,
        labels[e.type],
        e.externalId,
        e.id,
      ]
        .join(' ')
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
  )
  const available = Array.from(new Set(events.flatMap((e) => [e.at.slice(0, 4), e.at.slice(0, 7)])))
    .sort()
    .reverse()
  function totalRealized(legs: typeof trades) {
    const realized = legs.filter((t) => !id || t.assetId === id)
    return !realized.length || realized.some((t) => t.realized === null)
      ? null
      : realized.reduce((s, t) => s.plus(t.realized ?? 0), new D(0)).toString()
  }
  const total = totalRealized(visible.flatMap((e) => byEvent.get(e.id) ?? []))
  const purchases = visible.filter((e) => e.assetId === id && e.type === 'BUY')
  const costs = purchases.map(
    (e) => byEvent.get(e.id)?.find((t) => t.assetId === id && t.accountId === e.accountId)?.net,
  )
  const purchaseAverage =
    purchases.length && costs.every((c) => c != null)
      ? costs
          .reduce<InstanceType<typeof D>>((sum, c) => sum.plus(c ?? 0), new D(0))
          .div(purchases.reduce((sum, e) => sum.plus(e.quantity), new D(0)))
          .toString()
      : null
  return (
    <>
      {demo && (
        <p className="hint">
          Operações fictícias, geradas apenas para demonstrar os cálculos da carteira.
        </p>
      )}
      <Table
        title="Histórico de operações"
        headers={['Operação', 'Conta', 'Ativo', 'Quantidade', 'Bruto', 'Realizado', 'Ciclo', 'Ação']}
        rows={[...visible].reverse().map((e) => {
          const legs = byEvent.get(e.id) ?? []
          const trade = legs.find((t) => t.assetId === e.assetId && t.accountId === e.accountId)
          const realized = totalRealized(legs)
          const reference = readPtax(e.metadata?.fxReference)
          const projected =
            !e.fx && e.currency !== base && e.type !== 'FX_CONVERSION' && displayFx?.[e.at]
          return {
            key: e.id,
            cells: [
              <details key={e.id}>
                <summary>
                  {labels[e.type]}
                  {demo ? '' : ` · ${date(e.at)}`}
                </summary>
                <div className="detail">
                  {!demo && <p>{new Date(e.at).toLocaleString('pt-BR')}</p>}
                  <p>Origem: {e.source}</p>
                  <p>ID: {e.externalId ?? e.id}</p>
                  <p className="sensitive">
                    Preço: {money(e.price, e.currency, 6)} · Taxa: {format(e.fee ?? '0')}{' '}
                    {asset(e.feeAssetId)?.ticker ?? e.currency}
                  </p>
                  <p className="sensitive">
                    Câmbio: {format(e.fx)} · Líquido: {cash(trade?.net)}
                  </p>
                  {reference && (
                    <p>
                      <PtaxProvenance reference={reference} />
                    </p>
                  )}
                  {projected && (
                    <p>
                      Apenas para exibição: {format(projected.brlPerUsd)} BRL/USD ·{' '}
                      <PtaxProvenance reference={projected} />
                    </p>
                  )}
                  {e.metadata?.executedFx && (
                    <p className="sensitive">
                      Câmbio executado: {format(e.metadata.executedFx)} BRL/USD
                    </p>
                  )}
                  {legs.map((leg) => (
                    <p className="sensitive" key={leg.assetId + leg.accountId}>
                      {asset(leg.assetId)?.ticker} · {account(leg.accountId)?.name} · Ciclo {leg.cycle} ·
                      Saldo {format(leg.quantity)} · Realizado {cash(leg.realized)}
                    </p>
                  ))}
                  {e.note && <p>{e.note}</p>}
                </div>
              </details>,
              account(e.accountId)?.name + (e.toAccountId ? ` → ${account(e.toAccountId)?.name}` : ''),
              <a key={e.id} className="link" href={`#ativo/${e.assetId}`}>
                {asset(e.assetId)?.ticker}
              </a>,
              <span key={e.id} className="sensitive">
                {format(e.quantity)}
                {e.toAssetId && ` → ${format(e.toQuantity)} ${asset(e.toAssetId)?.ticker}`}
              </span>,
              <span key={e.id} className="sensitive">
                {cash(trade?.gross)}
              </span>,
              <span key={e.id} className={`sensitive ${tone(realized)}`}>
                {cash(realized)}
              </span>,
              (id ? legs.find((t) => t.assetId === id) : trade)?.cycle ?? '—',
              demo ? (
                '—'
              ) : (
                <div key={e.id} className="filters">
                  <button type="button" className="link" onClick={() => open('correct', { id: e.id })}>
                    Editar
                  </button>
                  <button type="button" className="link" onClick={() => open('reverse', { id: e.id })}>
                    Estornar
                  </button>
                </div>
              ),
            ],
          }
        })}
      >
        <div className="filters">
          {!demo && (
            <select aria-label="Período UTC" value={period} onChange={(e) => setPeriod(e.target.value)}>
              <option value="">Todo o histórico</option>
              {available.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          )}
          <input
            type="search"
            aria-label="Buscar operações"
            placeholder="Buscar operação"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      </Table>
      {!!visible.length && (
        <p className="hint sensitive">
          Realizado na seleção: {cash(total)}
          {id && ` • Média de compras na seleção (unidades originais): ${cash(purchaseAverage, 4)}`}
          {!demo && ' • Período em UTC'}
        </p>
      )}
    </>
  )
}
type AuditEntry = {
  seq: string
  status: 'OPEN' | 'RESOLVED' | 'REOPENED' | 'UPDATED'
  details: Issue
  cause: { action: string; id?: string }
  recordedAt: string
  methodology: string
}
function AuditHistory() {
  const { email, base, asset, account } = usePortfolio()
  const { data, error } = useQuery({
    queryKey: ['reconciliation', email, base],
    queryFn: () => request<{ history: AuditEntry[] }>(`reconciliation?base=${base}`),
    retry: false,
    gcTime: 0,
  })
  if (error)
    return (
      <p role="alert" className="negative">
        {error.message}
      </p>
    )
  if (!data) return <p className="hint">Consultando histórico…</p>
  const actions: Record<string, string> = {
    'event.created': 'Operação registrada',
    'event.reversed': 'Estorno',
    'price.created': 'Cotação',
    'holding.created': 'Composição',
    'import.confirmed': 'Importação',
    'methodology.feeDefault': 'Regra: taxa em branco vale zero',
  }
  return (
    <Table
      title="Histórico da conciliação"
      headers={['Data local', 'Status', 'Inconsistência', 'Ativo', 'Conta', 'Origem', 'Metodologia']}
      rows={[...data.history].reverse().map((h) => ({
        key: String(h.seq),
        cells: [
          new Date(h.recordedAt).toLocaleString('pt-BR'),
          h.details.code === 'RETROACTIVE'
            ? 'Informativo'
            : { OPEN: 'Aberta', RESOLVED: 'Resolvida', REOPENED: 'Reaberta', UPDATED: 'Atualizada' }[
                h.status
              ],
          h.details.message,
          asset(h.details.assetId)?.ticker,
          account(h.details.accountId)?.name ?? '—',
          actions[h.cause.action] ?? h.cause.action,
          h.methodology,
        ],
      }))}
    />
  )
}
export function Audit() {
  const { issues, asset, account, open, cash, demo, byAccount, base } = usePortfolio()
  if (!issues.length)
    return (
      <>
        <section className="card welcome">
          <ShieldCheck size={36} />
          <h2>Sem pendências detectadas</h2>
        </section>
        {!demo && <AuditHistory />}
      </>
    )
  return (
    <>
      <p className="muted">
        Revise o extrato antes de ajustar um saldo ou estornar uma operação. Nenhuma divergência é
        corrigida automaticamente.
      </p>
      {issues.map((i) => {
        const p = byAccount.find((p) => p.assetId === i.assetId && p.accountId === i.accountId)
        return (
          <section
            className="card issue"
            key={[i.code, i.assetId, i.accountId, ...i.eventIds].join(':')}
          >
            <CardTitle title={i.message}>
              <span className={i.severity === 'high' ? 'negative' : 'warn'}>
                {{ high: 'Alta', medium: 'Média', low: 'Baixa' }[i.severity]}
              </span>
            </CardTitle>
            <p>
              {asset(i.assetId)?.ticker} {account(i.accountId)?.name}{' '}
              {p && <span className="sensitive">· Saldo: {format(p.quantity)}</span>}{' '}
              {['NO_QUOTE', 'ESTIMATED', 'STALE_QUOTE'].includes(i.code) ? (
                <span>
                  · Avaliação {i.code === 'NO_QUOTE' ? 'pendente' : 'provisória'} em {base}
                </span>
              ) : (
                <>
                  · Impacto: <span className="sensitive">{cash(i.impact)}</span>
                </>
              )}
            </p>
            <p className="muted">{i.suggestion}</p>
            {i.eventIds.length > 0 && <small>Operações: {i.eventIds.join(', ')}</small>}
            <div className="actions">
              <a href={`#ativo/${i.assetId}`} className="btn">
                Ver histórico
              </a>
              {!demo && p && new D(p.quantity).lt(0) && (
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    open('event', { assetId: i.assetId, accountId: i.accountId, adjustment: true })
                  }
                >
                  Registrar ajuste
                </button>
              )}
              {!demo && ['NO_QUOTE', 'ESTIMATED', 'EXPOSURE'].includes(i.code) && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => open('price', { assetId: i.assetId })}
                >
                  Informar cotação
                </button>
              )}
            </div>
          </section>
        )
      })}
      {!demo && <AuditHistory />}
    </>
  )
}
function Simulation({ p }: { p: Position }) {
  const { cash, base, totals, asset } = usePortfolio()
  const nominal = settlementCurrency(asset(p.assetId)) === base
  const [qty, setQty] = useState('')
  const [manualPrice, setPrice] = useState('')
  const price = nominal ? '1' : manualPrice
  const valid = [qty, price].every(
    (x) => /^\d{1,24}([.,]\d{1,24})?$/.test(x) && new D(x.replace(',', '.')).gt(0),
  )
  const q = new D(valid ? qty.replace(',', '.') : 0)
  const value = q.mul(valid ? price.replace(',', '.') : 0)
  const nextQty = q.plus(p.quantity)
  const nextCost = p.cost !== null ? value.plus(p.cost) : null
  const breakeven =
    !p.partialHistory &&
    nextCost !== null &&
    p.realized !== null &&
    p.income !== null &&
    p.expenses !== null &&
    p.tax !== null
      ? nextCost.minus(p.realized).minus(p.income).plus(p.expenses).plus(p.tax)
      : null
  const weight =
    p.marketValue !== null && totals.marketValue !== null && value.plus(totals.marketValue).gt(0)
      ? value.plus(p.marketValue).div(value.plus(totals.marketValue))
      : null
  return (
    <section className="card">
      <CardTitle title="Simular compra" />
      <p className="hint">Hipótese sem taxas, com dinheiro novo. Não altera a carteira.</p>
      <div className="formGrid">
        <DecimalInput title="Quantidade" value={qty} onValueChange={setQty} />
        {nominal ? (
          <p className="hint">Valor unitário: {cash('1')}</p>
        ) : (
          <DecimalInput title={`Preço (${base})`} value={price} onValueChange={setPrice} />
        )}
      </div>
      {valid && nextQty.gt(0) ? (
        <Facts
          rows={[
            ['Novo preço médio', cash(nextCost?.div(nextQty).toString(), 4)],
            ['Novo custo contábil', cash(nextCost?.toString())],
            ['Capital líquido negociado', cash(p.net === null ? null : value.plus(p.net).toString())],
            ['Novo equilíbrio', cash(breakeven?.div(nextQty).toString(), 4)],
            ['Participação estimada', pct(weight?.toString())],
          ]}
        />
      ) : (
        <Empty>
          {nominal ? 'Informe uma quantidade positiva.' : 'Informe quantidade e preço positivos.'}
        </Empty>
      )}
    </section>
  )
}
function AssetHistory({ id }: { id: string }) {
  const { demo, prices, trades, events, base, account, asset } = usePortfolio()
  const nominal = settlementCurrency(asset(id)) === base
  const ids = Array.from(new Set(trades.filter((t) => t.assetId === id).map((t) => t.accountId)))
  const [accountId, setAccountId] = useState(ids[0])
  if (demo) return null
  const byId = new Map(events.map((e) => [e.id, e]))
  const points = [
    ...prices
      .filter((p) => !nominal && p.assetId === id && p.kind !== 'NAV')
      .map((p) => {
        const local = new D(p.price)
        const price =
          p.currency === base ? local : !p.fx ? null : base === 'USD' ? local.div(p.fx) : local.mul(p.fx)
        return { at: p.at, Cotação: price?.toNumber() ?? null }
      }),
    ...trades
      .filter((t) => t.assetId === id && t.accountId === accountId)
      .map((t) => {
        const e = byId.get(t.eventId)
        const point =
          t.gross && e && ['BUY', 'SELL'].includes(e.type)
            ? { [labels[e.type]]: new D(t.gross).div(e.quantity).toNumber() }
            : {}
        return {
          at: t.at,
          ...(nominal && { Cotação: 1 }),
          'Preço médio': t.average ? new D(t.average).toNumber() : null,
          Equilíbrio: t.breakEven ? new D(t.breakEven).toNumber() : null,
          Quantidade: new D(t.quantity).toNumber(),
          ...point,
        }
      }),
  ].sort((a, b) => a.at.localeCompare(b.at))
  return (
    <section className="card">
      <CardTitle title={`Histórico do ativo · ${base}`}>
        {!!ids.length && (
          <select
            aria-label="Histórico por conta"
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
          >
            {ids.map((i) => (
              <option key={i} value={i}>
                {account(i)?.name}
              </option>
            ))}
          </select>
        )}
      </CardTitle>
      {points.length < 2 ? (
        <Empty>Insira mais operações ou cotações nesta moeda.</Empty>
      ) : (
        <div className="chart sensitive">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={points}>
              <XAxis dataKey="at" tickFormatter={date} minTickGap={50} />
              <YAxis />
              <YAxis yAxisId="q" orientation="right" />
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <Tooltip
                contentStyle={{ background: 'var(--panel)', borderColor: 'var(--border)' }}
                labelFormatter={(x) => date(String(x))}
              />
              <Legend />
              <Line dataKey="Cotação" stroke="var(--text)" connectNulls />
              <Line dataKey="Preço médio" stroke="var(--blue)" type="stepAfter" />
              <Line dataKey="Equilíbrio" stroke="var(--purple)" type="stepAfter" />
              <Line dataKey="Quantidade" yAxisId="q" stroke="var(--gold)" type="stepAfter" />
              <Scatter dataKey="Compra" fill="var(--mint)" />
              <Scatter dataKey="Venda" fill="var(--red)" />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  )
}
export function AssetPage({ id }: { id: string }) {
  const { asset, positions, open, cash, exposures, appliedMarketQuotes, base } = usePortfolio()
  const p = positions.find((p) => p.assetId === id)
  const exposure = exposures.find((e) => e.assetId === id)
  const automaticQuote = appliedMarketQuotes?.find((quote) => quote.assetId === id)
  const instrument = asset(id)
  if (!instrument) return <Empty>Ativo não encontrado.</Empty>
  return (
    <>
      <a className="link" href="#carteira">
        <ArrowLeft size={15} />
        Carteira
      </a>
      <div className="titleBar">
        <AssetLabel id={id} />
        <button type="button" className="btn primary" onClick={() => open('event', { assetId: id })}>
          <Plus size={16} />
          Nova operação
        </button>
      </div>
      <Alert />
      {settlementCurrency(instrument) === base && (
        <p className="hint">
          Cada unidade de caixa vale {cash('1')} na própria moeda. Não é necessário cadastrar cotação.
        </p>
      )}
      {!p && instrument.catalogId && !settlementCurrency(instrument) && (
        <CatalogQuote id={instrument.catalogId} />
      )}
      {p && (
        <>
          <div className="pair">
            <section className="card">
              <CardTitle title="Posição atual" />
              <Facts
                rows={[
                  ['Cotação', cash(p.price, 6)],
                  ['Quantidade', format(p.quantity)],
                  ['Custo contábil', cash(p.cost)],
                  ['Preço médio contábil', cash(p.average, 4)],
                  ['Equilíbrio histórico', cash(p.breakEven, 4)],
                  ['Valor de mercado', cash(p.marketValue)],
                  ['Resultado em aberto', cash(p.unrealized)],
                  ['Variação sobre o custo', <Change key="open" ratio={p.unrealizedRatio} />],
                  ['Exposição consolidada', format(exposure?.quantity)],
                ]}
              />
              {automaticQuote && (
                <p className={automaticQuote.stale ? 'warn' : 'hint'}>
                  {automaticQuote.source} · {new Date(automaticQuote.at).toLocaleString('pt-BR')}
                  {automaticQuote.stale && ' · Desatualizada'}
                  {base !== instrument.currency && automaticQuote.fxReference && (
                    <>
                      <br />
                      <PtaxProvenance reference={automaticQuote.fxReference} />
                    </>
                  )}
                </p>
              )}
              <a className="link" href="#exposicao">
                Ver exposição indireta
              </a>
            </section>
            <section className="card">
              <CardTitle title="Memória financeira" />
              <Facts
                rows={[
                  ['Total comprado', cash(p.bought)],
                  ['Total vendido', cash(p.sold)],
                  ['Preço histórico de compra', cash(p.historicalBuy, 4)],
                  ['Preço histórico de venda', cash(p.historicalSell, 4)],
                  ['Capital líquido negociado', cash(p.net)],
                  ['Realizado', cash(p.realized)],
                  ['Receitas', cash(p.income)],
                  ['Despesas', cash(p.expenses)],
                  ['Impostos', cash(p.tax)],
                  ['Resultado acumulado', cash(p.result)],
                  ['Custo histórico das unidades', cash(p.historicalCost)],
                  ['Acumulado sobre custo histórico', <Change key="total" ratio={p.resultRatio} />],
                ]}
              />
              {p.net !== null && new D(p.net).lt(0) && (
                <p className="positive">Capital negociado já recuperado.</p>
              )}
            </section>
          </div>
          <AssetHistory key={id} id={id} />
          <Positions id={id} />
          <Simulation p={p} />
        </>
      )}
      <Transactions id={id} />
    </>
  )
}

function AutomaticMarket() {
  const { assets, marketQuotes, prices } = usePortfolio()
  const query = useClosings()
  const quotes = new Map(marketQuotes?.map((q) => [q.assetId, q]))
  const attempts = new Map(query.data?.items.map((t) => [t.assetId, t.quoteAttempt]))
  return (
    <>
      <ClosePanel query={query} />
      <Table
        title="Cotações automáticas"
        headers={[
          'Ativo',
          'Situação',
          'Preço em USD',
          'Preço em BRL',
          'Hora do preço',
          'Última tentativa',
          'Fonte',
        ]}
        rows={assets
          .filter((a) => a.catalogId || quotes.has(a.id) || !settlementCurrency(a))
          .map((a) => {
            const quote = quotes.get(a.id)
            const attempted = attempts.get(a.id)
            if (!quote)
              return {
                key: a.id,
                cells: [
                  a.ticker,
                  prices.some((p) => p.assetId === a.id && p.kind !== 'NAV') ? (
                    'Manual'
                  ) : (
                    <span className="warn" key="status">
                      Indisponível
                    </span>
                  ),
                  '—',
                  '—',
                  '—',
                  attempted ? new Date(attempted).toLocaleString('pt-BR') : '—',
                  attempts.has(a.id) ? 'Sem referência' : 'Sem cobertura automática',
                ],
              }
            return {
              key: quote.assetId,
              cells: [
                a.ticker,
                <span
                  key="status"
                  className={quote.stale ? 'warn' : quote.marketClosed ? 'muted' : 'positive'}
                >
                  {quote.stale ? 'Desatualizada' : quote.marketClosed ? 'Mercado fechado' : 'Atualizada'}
                </span>,
                format(quote.usd, 24, 2),
                format(quote.brl, 24, 2),
                new Date(quote.at).toLocaleString('pt-BR'),
                new Date(attempted ?? quote.collectedAt).toLocaleString('pt-BR'),
                <span key={quote.assetId}>
                  {quote.source}
                  {quote.fxReference && (
                    <>
                      <br />
                      <small>
                        <PtaxProvenance reference={quote.fxReference} /> ·{' '}
                        {format(quote.fxReference.brlPerUsd)}
                      </small>
                    </>
                  )}
                </span>,
              ],
            }
          })}
      >
        <small>Preços de mercado e caixa em outra moeda pela PTAX.</small>
      </Table>
    </>
  )
}
