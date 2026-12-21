import type { PtaxReference } from '@carteira/domain/types'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeftRight, History, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { DecimalInput } from './form-controls'
import { CardTitle, D, Facts, format, money, request, usePortfolio } from './ui'

export type PtaxPolicy = 'exact' | 'previous'
export type PtaxSide = 'buy' | 'sell'
export type PtaxQuote = {
  requestedDate: string
  policy: PtaxPolicy
  side: PtaxSide
  status: 'available' | 'unpublished' | 'unavailable' | 'no-reference'
  reference: PtaxReference | null
  stale?: boolean
}

const sides = { buy: 'compra', sell: 'venda' }
const ptDate = (value: string) => value.split('-').reverse().join('/')
const ptTime = (value: string) =>
  new Date(value).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  })
const quoteDay = (reference: PtaxReference) =>
  `${ptDate(reference.effectiveDate)} · ${ptTime(reference.quotedAt)} (Brasília)`

export function readPtax(value?: string): PtaxReference | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(value)
    return parsed?.source === 'BCB/PTAX' &&
      typeof parsed.effectiveDate === 'string' &&
      typeof parsed.requestedDate === 'string' &&
      typeof parsed.quotedAt === 'string' &&
      typeof parsed.brlPerUsd === 'string' &&
      (parsed.side === 'buy' || parsed.side === 'sell')
      ? parsed
      : null
  } catch {
    return null
  }
}

export function PtaxProvenance({ reference }: { reference: PtaxReference }) {
  return (
    <>
      {reference.source} · {reference.bulletin} · {sides[reference.side]} · {quoteDay(reference)}
      {reference.previous && ` · Anterior a ${ptDate(reference.requestedDate)}`}
    </>
  )
}

const statuses = {
  available: '',
  unpublished: 'Fechamento ainda não publicado para esse instante.',
  unavailable: 'A fonte oficial está indisponível e não há uma referência aplicável em cache.',
  'no-reference': 'Sem fechamento aplicável para a data e a política selecionadas.',
}

export function PtaxField({
  at,
  manual,
  policy,
  change,
  explicitSkip,
}: {
  at?: string
  manual?: string
  policy: PtaxPolicy | ''
  change: (policy: PtaxPolicy | '') => void
  explicitSkip?: boolean
}) {
  const [lookup, setLookup] = useState('')
  const [side, setSide] = useState<PtaxSide | ''>('')
  const instant = at ? new Date(at) : null
  const iso = instant && !Number.isNaN(instant.getTime()) ? instant.toISOString() : ''
  const params = new URLSearchParams({ at: iso, policy })
  if (side) params.set('side', side)
  const target = iso && policy && !manual ? params.toString() : ''
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['ptax', target],
    queryFn: () => request<PtaxQuote>(`ptax?${target}`),
    enabled: !!target && lookup === target,
    retry: false,
    staleTime: 60_000,
  })
  return (
    <div className="ptaxField">
      <label>
        Referência PTAX
        <select
          name={explicitSkip && !policy ? undefined : 'fxPolicy'}
          value={policy}
          onChange={(e) => {
            setLookup('')
            change(e.target.value as PtaxPolicy | '')
          }}
          disabled={!!manual}
        >
          <option value="">Não consultar</option>
          <option value="exact">Fechamento do dia, se publicado</option>
          <option value="previous">Permitir fechamento anterior</option>
        </select>
      </label>
      {explicitSkip && !manual && !policy && <input type="hidden" name="fxPolicy" value="none" />}
      {policy && !manual && (
        <label>
          Série PTAX
          <select
            name="fxSide"
            value={side}
            onChange={(e) => {
              setSide(e.target.value as PtaxSide | '')
              setLookup('')
            }}
          >
            <option value="">Padrão gerencial</option>
            <option value="buy">Compra</option>
            <option value="sell">Venda</option>
          </select>
        </label>
      )}
      {manual ? (
        <small>Câmbio informado prevalece sobre a PTAX.</small>
      ) : (
        policy &&
        at !== undefined && (
          <>
            <button
              type="button"
              className="link"
              disabled={!target || isFetching}
              onClick={() => (lookup === target ? void refetch() : setLookup(target))}
            >
              {isFetching ? 'Consultando…' : 'Consultar referência'}
            </button>
            {lookup === target && data?.reference && (
              <p className="hint">
                <strong>{format(data.reference.brlPerUsd, 8)} BRL/USD</strong>
                <br />
                <PtaxProvenance reference={data.reference} />
              </p>
            )}
            {lookup === target && data && !data.reference && (
              <p className="warn" role="status">
                {statuses[data.status]}
              </p>
            )}
            {lookup === target && error && (
              <p className="negative" role="alert">
                {error.message}
              </p>
            )}
          </>
        )
      )}
    </div>
  )
}

export function PtaxSummary() {
  const { state } = usePortfolio()
  const latest = (state as typeof state & { ptax?: PtaxQuote }).ptax
  return (
    <section className="card ptaxSummary" aria-label="Câmbio de referência">
      <div>
        <h2>PTAX de fechamento</h2>
        {latest?.reference ? (
          <p className="hint">
            <PtaxProvenance reference={latest.reference} />
            {latest.stale && ' · Último valor em cache; fonte indisponível'}
          </p>
        ) : (
          <p className="hint">Sem fechamento em cache. Consulte a fonte oficial.</p>
        )}
      </div>
      {latest?.reference && <strong>{format(latest.reference.brlPerUsd, 8)} BRL/USD</strong>}
      <a href="#mercado" className="link">
        Consultar PTAX <ArrowLeftRight size={15} />
      </a>
    </section>
  )
}

export function PtaxMarket() {
  const { state, open, refresh } = usePortfolio()
  const latest = (state as typeof state & { ptax?: PtaxQuote }).ptax
  const [checked, setChecked] = useState(false)
  const [side, setSide] = useState<PtaxSide | ''>('')
  const [at, setAt] = useState('')
  const [policy, setPolicy] = useState<PtaxPolicy>('exact')
  const [lookup, setLookup] = useState('')
  const params = new URLSearchParams(at ? { date: at, policy } : {})
  if (side) params.set('side', side)
  const target = params.toString()
  const current = useQuery({
    queryKey: ['ptax-market', lookup],
    queryFn: async () => {
      const result = await request<PtaxQuote>(`ptax?${lookup}`)
      void refresh()
      return result
    },
    enabled: checked,
    retry: false,
    staleTime: 60_000,
  })
  const quote = checked ? current.data : latest
  const ref = quote?.reference
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [period, setPeriod] = useState('')
  const history = useQuery({
    queryKey: ['ptax-history', period],
    queryFn: () => request<{ quotes: PtaxReference[]; unavailable: boolean }>(`ptax/history?${period}`),
    enabled: !!period,
    retry: false,
    staleTime: 60_000,
  })
  const [dir, setDir] = useState<'USD' | 'BRL'>('USD')
  const [amount, setAmount] = useState('1')
  const decimal = amount.trim().replace(',', '.')
  const converted =
    ref && /^\d{1,24}(?:\.\d{1,24})?$/.test(decimal)
      ? (dir === 'USD'
          ? new D(decimal).times(ref.brlPerUsd)
          : new D(decimal).div(ref.brlPerUsd)
        ).toFixed()
      : null
  return (
    <section className="card stack">
      <CardTitle title="PTAX oficial · USD / BRL">
        <button type="button" className="btn" onClick={() => open('ptax-backfill')}>
          <History size={16} /> Preencher câmbio pendente
        </button>
      </CardTitle>
      <form
        className="ptaxFilters"
        onSubmit={(e) => {
          e.preventDefault()
          setChecked(true)
          if (checked && target === lookup) void current.refetch()
          else setLookup(target)
        }}
      >
        <label>
          Data de Brasília (opcional)
          <input type="date" value={at} onChange={(e) => setAt(e.target.value)} />
        </label>
        <label>
          Série de referência
          <select value={side} onChange={(e) => setSide(e.target.value as PtaxSide | '')}>
            <option value="">Padrão gerencial</option>
            <option value="buy">Compra</option>
            <option value="sell">Venda</option>
          </select>
        </label>
        <label>
          Data permitida
          <select
            value={policy}
            onChange={(e) => setPolicy(e.target.value as PtaxPolicy)}
            disabled={!at}
          >
            <option value="exact">Somente a data</option>
            <option value="previous">Permitir anterior</option>
          </select>
        </label>
        <button className="btn primary" type="submit" disabled={current.isFetching}>
          <RefreshCw size={15} /> {current.isFetching ? 'Consultando…' : 'Consultar'}
        </button>
      </form>
      {current.error && (
        <p className="negative" role="alert">
          {current.error.message}
        </p>
      )}
      {quote?.stale && (
        <p className="warn">Fonte indisponível; exibindo o último fechamento em cache.</p>
      )}
      {quote && !ref && (
        <p className="warn" role="status">
          {statuses[quote.status]}
        </p>
      )}
      {ref && (
        <div className="pair">
          <section className="ptaxResult">
            <p className="hint">
              <PtaxProvenance reference={ref} />
            </p>
            <Facts
              rows={[
                ['Compra', `${format(ref.buy, 8)} BRL/USD`],
                ['Venda', `${format(ref.sell, 8)} BRL/USD`],
                ['Taxa selecionada', `${format(ref.brlPerUsd, 8)} BRL/USD`],
              ]}
            />
          </section>
          <section className="ptaxResult stack">
            <div className="formGrid">
              <DecimalInput title="Valor" value={amount} onValueChange={setAmount} />
              <label>
                Converter de
                <select value={dir} onChange={(e) => setDir(e.target.value as 'USD' | 'BRL')}>
                  <option>USD</option>
                  <option>BRL</option>
                </select>
              </label>
            </div>
            <strong className="sensitive">{money(converted, dir === 'USD' ? 'BRL' : 'USD')}</strong>
            <small>Conversão de referência, não uma operação registrada.</small>
          </section>
        </div>
      )}
      <details>
        <summary>Consultar histórico por período</summary>
        <form
          className="ptaxFilters"
          onSubmit={(e) => {
            e.preventDefault()
            const query = new URLSearchParams({ from, to })
            if (side) query.set('side', side)
            if (period === query.toString()) void history.refetch()
            else setPeriod(query.toString())
          }}
        >
          <label>
            Data inicial
            <input
              type="date"
              value={from}
              required
              max={to || undefined}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            Data final
            <input
              type="date"
              value={to}
              min={from || undefined}
              required
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <button className="btn" type="submit" disabled={history.isFetching}>
            {history.isFetching ? 'Consultando…' : 'Consultar período'}
          </button>
        </form>
        {history.error && (
          <p className="negative" role="alert">
            {history.error.message}
          </p>
        )}
        {history.data && (
          <>
            {history.data.unavailable && (
              <p className="warn">
                A fonte não respondeu para todo o período. A lista pode estar incompleta.
              </p>
            )}
            {history.data.quotes.length ? (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Fechamento de Brasília</th>
                      <th>Compra (BRL/USD)</th>
                      <th>Venda (BRL/USD)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.data.quotes.map((item) => (
                      <tr key={item.effectiveDate}>
                        <td>{quoteDay(item)}</td>
                        <td>{format(item.buy, 8)}</td>
                        <td>{format(item.sell, 8)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="hint">Nenhum fechamento no período.</p>
            )}
          </>
        )}
      </details>
    </section>
  )
}

export function PtaxBackfill({ close }: { close: () => void }) {
  const { save, asset, events } = usePortfolio()
  const [policy, setPolicy] = useState<PtaxPolicy>('exact')
  const [side, setSide] = useState<PtaxSide | ''>('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [preview, setPreview] = useState<{
    items: { eventId: string; at: string; reference: PtaxReference }[]
    pending: number
    token: string
  }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        setError('')
        setBusy(true)
        const payload = {
          policy,
          ...(side ? { side } : {}),
          ...(from ? { from } : {}),
          ...(to ? { to } : {}),
        }
        try {
          if (preview) await save('ptax/backfill/confirm', { ...payload, token: preview.token })
          else setPreview(await request<NonNullable<typeof preview>>('ptax/backfill/preview', payload))
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Não foi possível preencher o câmbio.')
        } finally {
          setBusy(false)
        }
      }}
    >
      <p className="hint">
        Anexa a procedência do câmbio aos eventos que ainda não o têm, sem reescrever os lançamentos
        originais.
      </p>
      {!preview ? (
        <fieldset className="formGrid" disabled={busy}>
          <label>
            Política
            <select value={policy} onChange={(e) => setPolicy(e.target.value as PtaxPolicy)}>
              <option value="exact">Só fechamento já publicado do mesmo dia</option>
              <option value="previous">Permitir fechamento anterior</option>
            </select>
          </label>
          <label>
            Série de referência
            <select value={side} onChange={(e) => setSide(e.target.value as PtaxSide | '')}>
              <option value="">Padrão gerencial</option>
              <option value="buy">Compra</option>
              <option value="sell">Venda</option>
            </select>
          </label>
          <label>
            Início (Brasília, opcional)
            <input
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            Fim (Brasília, opcional)
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
        </fieldset>
      ) : (
        <>
          <p className="hint">
            {preview.items.length} referência(s) proposta(s) · {preview.pending} pendente(s).
          </p>
          {preview.items.length > 0 && (
            <div className="scroll preview">
              <table>
                <thead>
                  <tr>
                    <th>Operação</th>
                    <th>PTAX (BRL/USD)</th>
                    <th>Procedência</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.items.map(({ eventId, at, reference }) => (
                    <tr key={eventId}>
                      <td>
                        {asset(events.find((event) => event.id === eventId)?.assetId)?.ticker ?? eventId}{' '}
                        · {new Date(at).toLocaleString('pt-BR')}
                      </td>
                      <td>{format(reference.brlPerUsd, 8)}</td>
                      <td>
                        <PtaxProvenance reference={reference} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {error && (
        <p className="negative formError" role="alert">
          {error}
        </p>
      )}
      <div className="formEnd">
        <button
          type="button"
          className="btn"
          onClick={() => (preview ? setPreview(undefined) : close())}
          disabled={busy}
        >
          {preview ? 'Voltar' : 'Cancelar'}
        </button>
        <button
          type="submit"
          className="btn primary"
          disabled={busy || !!(preview && !preview.items.length)}
        >
          {busy ? 'Processando…' : preview ? 'Confirmar preenchimento' : 'Visualizar prévia'}
        </button>
      </div>
    </form>
  )
}
