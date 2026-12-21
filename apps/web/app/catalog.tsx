import type { Asset, AutomaticQuote } from '@carteira/domain/types'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { AssetIcon, format, kinds, request, usePortfolio } from './ui'

type Instrument = Asset & {
  status: 'ACTIVE' | 'OUT_OF_RANKING'
  source: string
  rank: number | null
  referenceDate: string
  assetId?: string
}

const coverageLabels = {
  TARGET_REACHED: 'Meta atingida',
  SMALL_UNIVERSE: 'Universo menor',
  SOURCE_LIMITED: 'Cobertura limitada pela fonte',
  NOT_RANKED: 'Sem ranking aplicável',
  UNAVAILABLE: 'Sem carga válida',
}

export function CatalogCoverage() {
  const [expanded, setExpanded] = useState(false)
  const { data, error, isFetching } = useQuery({
    queryKey: ['catalog-coverage'],
    queryFn: () =>
      request<{
        target: number
        items: {
          kind: string
          count: number
          searchable: number
          eligible?: number
          status: keyof typeof coverageLabels
          source?: string
          metric?: string
          window?: string
          referenceDate?: string
          reason?: string
        }[]
      }>('catalog/coverage'),
    enabled: expanded,
    retry: false,
    staleTime: 60_000,
  })
  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>Cobertura e fontes por classe</summary>
      {error && (
        <p className="negative" role="alert">
          {error.message}
        </p>
      )}
      {isFetching && <p role="status">Consultando cobertura…</p>}
      {data && (
        <>
          <p className="hint">Meta: {data.target} instrumentos por classe com ranking.</p>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Classe</th>
                  <th>Na busca</th>
                  <th>Lista inicial</th>
                  <th>Elegíveis no ranking</th>
                  <th>Cobertura</th>
                  <th>Fonte e métrica</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <tr key={item.kind}>
                    <td>{item.kind}</td>
                    <td>{item.searchable.toLocaleString('pt-BR')}</td>
                    <td>{item.count}</td>
                    <td>{item.eligible ?? '—'}</td>
                    <td>
                      {coverageLabels[item.status]}
                      {item.reason && (
                        <details className="detail">
                          <summary>Motivo</summary>
                          {item.reason}
                        </details>
                      )}
                    </td>
                    <td>
                      {item.source ? (
                        <>
                          {item.source} · {item.referenceDate}
                          <br />
                          <small>
                            {item.metric} · {item.window}
                          </small>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </details>
  )
}

export function CatalogQuote({ id }: { id: string }) {
  const supported = /^(us:|coingecko:|b3:(?!option:))/.test(id)
  const { data, isLoading, error } = useQuery({
    queryKey: ['catalog-quote', id],
    queryFn: () =>
      request<{ quote: Pick<AutomaticQuote, 'usd' | 'brl' | 'at' | 'source'> | null }>('catalog/quote', {
        id,
      }),
    enabled: supported,
    staleTime: 60_000,
    retry: false,
  })
  if (!supported) return null
  if (isLoading)
    return (
      <p className="hint" role="status">
        Consultando cotação…
      </p>
    )
  const quote = data?.quote
  if (error || !quote)
    return (
      <p className="hint" role="status">
        Cotação indisponível no momento.
      </p>
    )
  return (
    <div className="stack" role="status">
      <strong>
        {quote.usd && `US$ ${format(quote.usd, 24, 2)}`}
        {quote.usd && quote.brl && ' · '}
        {quote.brl && `R$ ${format(quote.brl, 24, 2)}`}
      </strong>
      <small className="hint">
        {quote.source} · {new Date(quote.at).toLocaleString('pt-BR')}
      </small>
    </div>
  )
}

export function CatalogSearch({
  initialQuery = '',
  onChoose,
  exclude,
}: {
  initialQuery?: string
  onChoose?: (assetId: string) => void | Promise<void>
  exclude?: string
}) {
  const { refresh, email } = usePortfolio()
  const client = useQueryClient()
  const [input, setInput] = useState(initialQuery)
  const [search, setSearch] = useState(initialQuery)
  const [kind, setKind] = useState('')
  const [market, setMarket] = useState('')
  const [currency, setCurrency] = useState('')
  const [inactive, setInactive] = useState(false)
  const [page, setPage] = useState(1)
  const [selection, setSelection] = useState<Instrument>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const id = useId()
  useEffect(() => {
    const timer = setTimeout(() => setSearch(input.trim()), 280)
    return () => clearTimeout(timer)
  }, [input])
  const params = new URLSearchParams({ q: search, page: String(page), limit: '10' })
  if (kind) params.set('kind', kind)
  if (market.trim()) params.set('market', market.trim())
  if (currency.trim()) params.set('currency', currency.trim().toUpperCase())
  if (inactive) params.set('includeInactive', 'true')
  const {
    data,
    isFetching,
    error: searchError,
    refetch,
  } = useQuery({
    queryKey: ['catalog', email, params.toString()],
    queryFn: () =>
      request<{ items: Instrument[]; total: number; page: number; limit: number }>(`catalog?${params}`),
    retry: false,
    staleTime: 30_000,
  })
  async function choose(item: Instrument) {
    setError('')
    setBusy(true)
    try {
      const key = item.assetId ?? (await request<{ id: string }>('catalog/link', { id: item.id })).id
      if (!item.assetId) {
        await refresh()
        await client.invalidateQueries({ queryKey: ['catalog', email] })
      }
      setSelection(undefined)
      await onChoose?.(key)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível vincular o ativo.')
    } finally {
      setBusy(false)
    }
  }
  if (selection) {
    const item = selection
    const identifiers = Object.entries(item.identifiers ?? {})
    return (
      <section className="catalogConfirm stack" aria-label="Instrumento selecionado">
        <div className="assetLabel catalogLabel">
          <AssetIcon item={item} />
          <div>
            <strong>
              {item.ticker} · {item.name}
            </strong>
            <small>
              {item.kind} · {item.market} · {item.currency}
            </small>
          </div>
        </div>
        <CatalogQuote id={item.id} />
        <p className="hint">
          {item.source} · {item.referenceDate}
          {item.rank === null ? '' : ` · Posição ${item.rank}`}
          {item.status === 'OUT_OF_RANKING' && ' · Fora do ranking atual'}
        </p>
        {identifiers.length > 0 && (
          <dl className="catalogIdentifiers">
            {identifiers.map(([key, value]) => (
              <div className="catalogIdentifier" key={key}>
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {!item.assetId && (
          <p className="hint">O vínculo inclui o ativo no cadastro, sem criar uma compra ou saldo.</p>
        )}
        {error && (
          <p className="negative" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="btn" onClick={() => setSelection(undefined)} disabled={busy}>
            Voltar à busca
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => choose(item)}
            disabled={busy || (!onChoose && !!item.assetId)}
          >
            {busy
              ? 'Vinculando…'
              : item.assetId
                ? onChoose
                  ? 'Selecionar ativo'
                  : 'Já vinculado'
                : 'Vincular à carteira'}
          </button>
        </div>
      </section>
    )
  }
  return (
    <section className="stack" aria-label="Busca no catálogo global">
      <label htmlFor={id}>
        Pesquisar no catálogo
        <span className="catalogSearchInput">
          <Search size={16} className="catalogSearchIcon" aria-hidden="true" />
          <input
            id={id}
            type="search"
            placeholder="Nome, ticker ou ISIN · Brasil, EUA e cripto"
            value={input}
            maxLength={120}
            onChange={(e) => {
              setInput(e.target.value)
              setPage(1)
            }}
          />
        </span>
      </label>
      <details>
        <summary>Filtros do catálogo</summary>
        <div className="catalogFilters">
          <label>
            Classe
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value)
                setPage(1)
              }}
            >
              <option value="">Todas</option>
              {kinds.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            Mercado / rede
            <input
              value={market}
              maxLength={80}
              onChange={(e) => {
                setMarket(e.target.value)
                setPage(1)
              }}
            />
          </label>
          <label>
            Moeda
            <input
              value={currency}
              maxLength={12}
              onChange={(e) => {
                setCurrency(e.target.value)
                setPage(1)
              }}
            />
          </label>
          <label className="check full">
            <input
              type="checkbox"
              checked={inactive}
              onChange={(e) => {
                setInactive(e.target.checked)
                setPage(1)
              }}
            />{' '}
            Incluir também referências antigas
          </label>
        </div>
      </details>
      {searchError ? (
        <div className="actions">
          <p className="negative" role="alert">
            {searchError.message}
          </p>
          <button type="button" className="btn" onClick={() => refetch()}>
            Tentar novamente
          </button>
        </div>
      ) : isFetching && !data ? (
        <p className="muted" role="status">
          Pesquisando…
        </p>
      ) : data?.items.length ? (
        <>
          <ul className="catalogResults" aria-label="Instrumentos encontrados">
            {data.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="catalogResult"
                  disabled={!!exclude && item.assetId === exclude}
                  onClick={() => {
                    setError('')
                    setSelection(item)
                  }}
                >
                  <AssetIcon item={item} />
                  <span className="catalogResultCopy">
                    <strong>
                      {item.ticker} · {item.name}
                    </strong>
                    <small>
                      {item.kind} · {item.market} · {item.currency}
                    </small>
                  </span>
                  <span className="hint">
                    {item.assetId
                      ? 'Vinculado'
                      : item.status === 'OUT_OF_RANKING'
                        ? 'Fora do ranking'
                        : ''}
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {data.total > data.limit && (
            <div className="row">
              <button
                aria-label="Página anterior"
                type="button"
                className="btn"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              <span role="status">
                Página {data.page} de {Math.ceil(data.total / data.limit)} · {data.total} instrumentos
              </span>
              <button
                aria-label="Próxima página"
                type="button"
                className="btn"
                disabled={page * data.limit >= data.total}
                onClick={() => setPage(page + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
        </>
      ) : (
        <p className="muted" role="status">
          Nenhum instrumento encontrado.
        </p>
      )}
    </section>
  )
}

export function AssetPicker({
  title,
  name,
  value,
  change,
  required = true,
  empty = 'Selecione um ativo',
  exclude,
  initialQuery,
}: {
  title: string
  name: string
  value?: string
  change: (value: string) => void
  required?: boolean
  empty?: string
  exclude?: string
  initialQuery?: string
}) {
  const { assets } = usePortfolio()
  const [catalog, setCatalog] = useState(false)
  const id = useId()
  return (
    <div className="assetPicker">
      <div className="row">
        <label htmlFor={id}>{title}</label>
        <button
          type="button"
          className="link"
          aria-label={`Buscar no catálogo: ${title}`}
          aria-expanded={catalog}
          onClick={() => setCatalog(!catalog)}
        >
          {catalog ? <X size={14} /> : <Search size={14} />} {catalog ? 'Fechar busca' : 'Catálogo'}
        </button>
      </div>
      <select
        id={id}
        name={name}
        value={value ?? ''}
        onChange={(e) => change(e.target.value)}
        required={required}
      >
        <option value="">{empty}</option>
        {assets
          .filter((asset) => asset.id !== exclude)
          .map((asset) => (
            <option key={asset.id} value={asset.id}>
              {asset.ticker} · {asset.market} · {asset.name}
            </option>
          ))}
      </select>
      {catalog && (
        <div className="catalogPanel">
          <CatalogSearch
            initialQuery={initialQuery}
            exclude={exclude}
            onChoose={(assetId) => {
              change(assetId)
              setCatalog(false)
            }}
          />
        </div>
      )}
    </div>
  )
}
