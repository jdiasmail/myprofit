import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CardTitle, format, request, usePortfolio } from './ui'

type Coverage = {
  assetId: string
  stored: number
  missing: number
  conflicts: number
  recovered: number
  quoteAttempt: string | null
  attemptedAt: string | null
  failed: boolean
  running: boolean
  retryAt: string | null
  through: string
  approximate: boolean
}
type Day = {
  date: string
  price?: string
  currency?: string
  source?: string
  origin?: 'DAILY' | 'BACKFILL'
  collectedAt?: string
  observedPrice?: string
  observedCurrency?: string
  conflict: boolean
}
const calendarDate = (day: string) => day.split('-').reverse().join('/')
const stamp = (value?: string | null) => (value ? new Date(value).toLocaleString('pt-BR') : '—')

export function useClosings() {
  const { email, demo } = usePortfolio()
  return useQuery({
    queryKey: ['closes', email],
    enabled: !demo,
    gcTime: 0,
    retry: false,
    queryFn: () => request<{ items: Coverage[] }>('closes'),
    refetchInterval: (query) =>
      query.state.data?.items.some((i) => i.running && !i.retryAt) ? 2000 : 60_000,
  })
}

export function ClosePanel({ query }: { query: ReturnType<typeof useClosings> }) {
  const { asset } = usePortfolio()
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [selected, setSelected] = useState('')
  const items = query.data?.items ?? []
  const current = items.find((i) => i.assetId === selected)
  const running = items.some((i) => i.running)
  const previous = useRef(false)
  useEffect(() => {
    if (previous.current && !running && query.data) {
      void client.invalidateQueries({ queryKey: ['evolution'] })
      setMessage('')
    }
    previous.current = running
  }, [client, query.data, running])
  const last = items
    .flatMap((t) => (t.attemptedAt ? [t.attemptedAt] : []))
    .sort()
    .at(-1)
  const sum = (field: 'stored' | 'missing' | 'recovered' | 'conflicts') =>
    items.reduce((n, t) => n + t[field], 0)
  const missing = sum('missing')
  const conflicts = sum('conflicts')
  const failures = items.filter((i) => i.failed && i.missing && !i.running).length
  const retryAt = items.flatMap((i) => (i.retryAt ? [i.retryAt] : [])).sort()[0]
  async function synchronize() {
    setBusy(true)
    try {
      const result = await request<{ queued: number }>('closes/sync', {})
      const state = await query.refetch()
      setMessage(
        !result.queued && state.data?.items.some((i) => i.missing)
          ? 'Consulta recente. Aguarde um minuto antes de tentar novamente.'
          : '',
      )
      void client.invalidateQueries({ queryKey: ['evolution'] })
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Não foi possível sincronizar.')
    } finally {
      setBusy(false)
    }
  }
  if (query.error)
    return (
      <section className="card warn" role="alert">
        Não foi possível consultar o histórico.{' '}
        <button type="button" className="link" onClick={() => query.refetch()}>
          Tentar novamente
        </button>
      </section>
    )
  if (!query.data) return <p className="hint">Verificando fechamentos…</p>
  if (!items.length)
    return (
      <section className="card">
        <h2>Fechamentos diários</h2>
        <p className="hint">
          Vincule um ativo compatível do catálogo para acompanhar o histórico automático.
        </p>
      </section>
    )
  return (
    <section className="card stack closePanel">
      <CardTitle title="Fechamentos diários">
        <div className="actions">
          <button
            type="button"
            className="link"
            aria-expanded={!!current}
            onClick={() =>
              setSelected(
                current ? '' : (items.find((i) => i.missing || i.conflicts) ?? items[0]).assetId,
              )
            }
          >
            <CalendarDays size={15} />
            {current ? 'Ocultar histórico' : 'Ver histórico'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={synchronize}
            disabled={busy || running || !missing}
          >
            <RefreshCw size={15} className={busy || running ? 'animate-spin' : ''} />
            {busy || running ? 'Sincronizando…' : 'Sincronizar agora'}
          </button>
        </div>
      </CardTitle>
      <dl className="closeStats">
        <div>
          <dt>Ativos acompanhados</dt>
          <dd>{items.length}</dd>
        </div>
        <div>
          <dt>Fechamentos salvos</dt>
          <dd>{sum('stored').toLocaleString('pt-BR')}</dd>
        </div>
        <div>
          <dt>Novos na última coleta por ativo</dt>
          <dd>{sum('recovered').toLocaleString('pt-BR')}</dd>
        </div>
        <div>
          <dt>Datas sem preço automático</dt>
          <dd className={missing ? 'warn' : 'positive'}>{missing.toLocaleString('pt-BR')}</dd>
        </div>
      </dl>
      <div aria-live="polite">
        <strong className={running ? 'muted' : missing || conflicts ? 'warn' : 'positive'}>
          {running
            ? 'Buscando fechamentos…'
            : missing || conflicts
              ? 'Histórico com pendências'
              : sum('stored')
                ? 'Histórico em dia'
                : 'Aguardando o primeiro fechamento'}
        </strong>
        <small> · Última tentativa: {stamp(last)}</small>
        {retryAt && (
          <p className="warn">Limite de consultas da fonte. Retomada prevista para {stamp(retryAt)}.</p>
        )}
        {!!failures && (
          <p className="warn">Fonte indisponível para {failures} ativo(s). Nova tentativa automática.</p>
        )}
        {!!conflicts && (
          <p className="warn">
            {conflicts} divergência(s) da fonte. Os preços originais foram preservados.
          </p>
        )}
        {message && <p className="hint">{message}</p>}
      </div>
      <small>
        Verificação automática ao iniciar e a cada 30 minutos. Apenas dias encerrados.{' '}
        {items.some((i) => i.approximate) &&
          'Fora de 2025–2027, as lacunas em bolsa podem incluir feriados.'}
      </small>
      {current && (
        <>
          <div className="heading">
            <select
              aria-label="Ativo do histórico"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              {items.map((i) => (
                <option key={i.assetId} value={i.assetId}>
                  {asset(i.assetId)?.ticker} · {asset(i.assetId)?.market} · {i.missing + i.conflicts}{' '}
                  pendência(s)
                </option>
              ))}
            </select>
            <small>
              Até {calendarDate(current.through)} · Tentativa: {stamp(current.attemptedAt)}
            </small>
          </div>
          <CloseHistory key={selected} item={current} />
        </>
      )}
    </section>
  )
}

function CloseHistory({ item }: { item: Coverage }) {
  const { email, prices, open } = usePortfolio()
  const [page, setPage] = useState(1)
  const [pending, setPending] = useState(false)
  const { assetId } = item
  const { data, error } = useQuery({
    queryKey: ['close-days', email, assetId, page, pending, item.attemptedAt, item.through, item.stored],
    gcTime: 0,
    retry: false,
    queryFn: () =>
      request<{ total: number; days: Day[] }>(
        `closes?assetId=${assetId}&page=${page}&pending=${pending}`,
      ),
  })
  const br = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' })
  const manual = new Set(
    prices
      .filter((p) => p.assetId === assetId && p.kind !== 'NAV')
      .map((p) => br.format(new Date(p.at))),
  )
  return (
    <>
      <div className="heading">
        <label className="check">
          <input
            type="checkbox"
            checked={pending}
            onChange={(e) => {
              setPending(e.target.checked)
              setPage(1)
            }}
          />{' '}
          Só pendências
        </label>
        <div className="actions">
          <button type="button" className="link" disabled={page === 1} onClick={() => setPage(page - 1)}>
            Anterior
          </button>
          <small>
            Página {page} de {data ? Math.max(1, Math.ceil(data.total / 30)) : '…'}
          </small>
          <button
            type="button"
            className="link"
            disabled={!data || page * 30 >= data.total}
            onClick={() => setPage(page + 1)}
          >
            Próxima
          </button>
        </div>
      </div>
      {error ? (
        <p className="warn">Não foi possível ler as datas.</p>
      ) : !data ? (
        <small>Carregando histórico…</small>
      ) : !data.days.length ? (
        <small>Nenhuma data neste filtro.</small>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Data</th>
                <th>Preço automático</th>
                <th>Situação</th>
                <th>Fonte</th>
                <th>Coleta</th>
              </tr>
            </thead>
            <tbody>
              {data.days.map((d) => (
                <tr key={d.date}>
                  <td>{calendarDate(d.date)}</td>
                  <td>{d.price ? `${d.currency} ${format(d.price, 24, 2)}` : '—'}</td>
                  <td className={d.conflict || !d.price ? 'warn' : ''}>
                    {d.conflict
                      ? `Original mantido · fonte retornou ${d.observedCurrency} ${format(d.observedPrice, 24, 2)}`
                      : !d.price
                        ? 'Sem preço'
                        : d.origin === 'BACKFILL'
                          ? 'Recuperado'
                          : 'Diário'}
                    {manual.has(d.date)
                      ? ' · Manual registrada'
                      : (!d.price || d.conflict) && (
                          <>
                            {' '}
                            ·{' '}
                            <button
                              type="button"
                              className="link"
                              onClick={() =>
                                open('price', {
                                  assetId,
                                  month: d.date.slice(0, 7),
                                  sessionDate: d.date,
                                })
                              }
                            >
                              Informar cotação
                            </button>
                          </>
                        )}
                  </td>
                  <td>{d.source ?? '—'}</td>
                  <td>{stamp(d.collectedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
