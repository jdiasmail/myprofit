import type { TaxConfirm, TaxKind, TaxPreview, TaxSettings, TaxView } from '@carteira/domain'
import type { PtaxReference } from '@carteira/domain/types'
import { Plus, Trash2 } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { DecimalInput, Options } from './form-controls'
import { brl, day, groups, months } from './tax-format'
import { suggestRates } from './tax-suggestions'
import { labels, Modal, request, usePortfolio } from './ui'

const kinds: Record<TaxKind, string> = {
  STOCK: 'Ação à vista • Brasil',
  ETF: 'ETF de renda variável • Brasil',
  BDR: 'BDR',
  FII: 'Fundo imobiliário • Brasil',
  CRYPTO: 'Criptoativo / stablecoin',
  FOREIGN: 'Aplicação financeira no exterior',
  OTHER: 'Outro / revisar',
}
const losses = ['common', 'dayTrade', 'fii', 'foreign'] as const
const monthFields = {
  commonIR: 'IRRF comum',
  dayIR: 'IRRF day trade',
  fiiIR: 'IRRF de FII',
  paid6015: 'DARF 6015 pago',
  paidCrypto: 'DARF cripto pago',
} as const
const selectPairs = (items: Record<string, string>) => Object.entries(items) as [string, string][]
const decimal = (v: string) => v.replace(',', '.') || undefined

export function TaxEditor({
  view,
  close,
  saved,
}: {
  view: TaxView
  close: () => void
  saved: (v: TaxView) => void
}) {
  const { accounts, assets, asset, account, events } = usePortfolio()
  const {
    report: { year },
    settings,
    revision,
  } = view
  const [openings, setOpenings] = useState(() =>
    settings.openings.map((o) => ({ ...o, key: crypto.randomUUID() })),
  )
  const [extras, setExtras] = useState(settings.events)
  const [preview, setPreview] = useState<TaxView>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [key, setKey] = useState('')
  const [suggested, setSuggested] = useState('')
  async function searchRates() {
    setBusy(true)
    setSuggested('')
    setError('')
    try {
      const { quotes, unavailable } = await request<{ quotes: PtaxReference[]; unavailable: boolean }>(
        `ptax/history?from=${year}-01-01&to=${year}-12-31&side=sell`,
      )
      const additions = suggestRates(view, extras, quotes)
      setExtras([...extras, ...additions])
      setSuggested(
        `${additions.length} sugestões de venda do BCB para revisar. Datas sem fechamento e complementos existentes não foram alterados.${unavailable ? ' Fonte indisponível; confira o cache.' : ''}`,
      )
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const [search, setSearch] = useState('')
  const accountOptions: [string, string][] = accounts.map((a) => [a.id, `${a.broker} · ${a.name}`])
  const assetOptions: [string, string][] = assets.map((a) => [a.id, `${a.ticker} · ${a.market}`])
  const eventInfo = events
    .filter((e) => new Date(e.at).getTime() < Date.parse(`${year + 1}-01-01T03:00:00Z`))
    .map((e) => ({
      id: e.id,
      type: e.type,
      currency: e.currency,
      label: [
        new Date(e.at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
        asset(e.assetId)?.ticker,
        labels[e.type],
        e.quantity,
        account(e.accountId)?.name,
        e.id.slice(0, 8),
      ].join(' · '),
    }))
    .reverse()
  const selected = new Set(extras.map((e) => e.eventId))
  const available = eventInfo
    .filter((e) => !selected.has(e.id) && e.label.toLowerCase().includes(search.toLowerCase()))
    .slice(0, 100)
  function read(form: HTMLFormElement): TaxSettings {
    const data = new FormData(form)
    const val = (k: string) => String(data.get(k) ?? '').trim()
    const entries = (keys: string[], prefix: string) =>
      Object.fromEntries(keys.flatMap((k) => (val(prefix + k) ? [[k, decimal(val(prefix + k))]] : [])))
    return {
      resident: data.has('resident'),
      complete: data.has('complete'),
      accounts: accounts.flatMap(({ id }) => {
        const custody = val(`custody${id}`) as TaxSettings['accounts'][number]['custody']
        return custody ? [{ accountId: id, country: val(`country${id}`), custody }] : []
      }),
      assets: assets.flatMap(({ id }) => {
        const kind = val(`kind${id}`) as TaxKind
        return kind ? [{ assetId: id, kind }] : []
      }),
      openings: openings.map(({ key: k }) => ({
        accountId: val(`account${k}`),
        assetId: val(`asset${k}`),
        quantity: decimal(val(`qty${k}`)) ?? '',
        cost: decimal(val(`cost${k}`)) ?? '',
      })),
      losses: entries([...losses], 'loss'),
      ...(val('previous6015') || val('previous4600')
        ? { deferred: entries(['previous6015', 'previous4600'], '') }
        : {}),
      months: months.slice(1).flatMap((_, index) => {
        const month = index + 1
        const details = entries(Object.keys(monthFields), `m${month}`)
        return Object.keys(details).length ? [{ month, ...details }] : []
      }),
      events: extras.map(({ eventId }) => ({
        eventId,
        ...entries(['brl', 'fx', 'foreignTax', 'incomeIR'], eventId),
        ...(val(`${eventId}nature`)
          ? { nature: val(`${eventId}nature`) as TaxSettings['events'][number]['nature'] }
          : {}),
        ...(val(`${eventId}foreignTax`) ? { creditAllowed: data.has(`${eventId}credit`) } : {}),
      })),
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    setBusy(true)
    setError('')
    try {
      if (preview) {
        const payload: TaxConfirm = {
          year,
          settings: preview.settings,
          revision,
          token: preview.token,
          idempotencyKey: key,
          confirmed: true,
          reason: String(new FormData(form).get('reason')),
        }
        saved(await request<TaxView>('tax/confirm', payload))
      } else {
        const payload: TaxPreview = { year, settings: read(form), revision }
        setKey(crypto.randomUUID())
        setPreview(await request<TaxView>('tax/preview', payload))
      }
      form.closest('dialog')?.scrollTo(0, 0)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal wide title={`${preview ? 'Revisar versão' : 'Dados fiscais'} · ${year}`} close={close}>
      <form onSubmit={submit} className="taxForm">
        <fieldset hidden={!!preview} disabled={!!preview || busy}>
          <p className="muted">
            Estes dados valem para o ano selecionado. Não criam lançamentos nem mudam suas posições.
            {!revision &&
              (settings.assets.length > 0 ||
                settings.accounts.length > 0 ||
                settings.openings.length > 0) &&
              ' Sugestões do ano anterior: revise as contas, classificações, aberturas e perdas. Saldos pendentes ou fora da precisão de entrada não foram copiados.'}
          </p>
          <label className="check">
            <input type="checkbox" name="resident" defaultChecked={settings.resident} />
            Sou residente fiscal no Brasil e titular das operações.
          </label>
          <label className="check">
            <input type="checkbox" name="complete" defaultChecked={settings.complete} />
            Conferi todas as contas, os custos iniciais e os movimentos desde a origem ou desde 1º de
            janeiro até a data da apuração.
          </label>
          <details open>
            <summary>Instituições e custódia</summary>
            <p className="hint">
              Informe onde o intermediário é domiciliado. Use autocustódia apenas para operação sem
              intermediário. Cripto em custódia estrangeira será tratada como aplicação no exterior.
            </p>
            {!accounts.length && <p>Cadastre as contas em Cadastros para vincular os extratos.</p>}
            {accounts.map((a) => {
              const prev = settings.accounts.find((s) => s.accountId === a.id)
              return (
                <div key={a.id} className="taxAccount">
                  <strong>
                    {a.broker} · {a.name}
                  </strong>
                  <Options
                    name={`custody${a.id}`}
                    title="Custódia"
                    empty="A confirmar"
                    value={prev?.custody}
                    options={selectPairs({
                      BR: 'Instituição no Brasil',
                      FOREIGN: 'Instituição no exterior',
                      SELF: 'Autocustódia (BR)',
                    })}
                  />
                  <label>
                    País (ISO)
                    <input
                      name={`country${a.id}`}
                      defaultValue={prev?.country}
                      maxLength={2}
                      placeholder="BR, US…"
                      style={{ textTransform: 'uppercase' }}
                    />
                  </label>
                </div>
              )
            })}
          </details>
          <details>
            <summary>Classificação fiscal dos ativos</summary>
            <p className="hint">
              Confira a natureza do instrumento, não a exposição do fundo. Para um ETF estrangeiro,
              escolha aplicação financeira no exterior.
            </p>
            <div className="formGrid">
              {assets.map((a) => (
                <Options
                  key={a.id}
                  name={`kind${a.id}`}
                  title={`${a.ticker} · ${a.market}`}
                  empty={`Usar cadastro · ${a.kind}`}
                  value={settings.assets.find((s) => s.assetId === a.id)?.kind}
                  options={selectPairs(kinds)}
                />
              ))}
            </div>
          </details>
          <details>
            <summary>Saldos em 01/01 e prejuízos anteriores</summary>
            <p className="hint">
              A abertura substitui o saldo anterior desse ativo na conta. Não duplique eventos de
              abertura do próprio ano. Informe o custo total em reais, não o preço médio.
            </p>
            {openings.map(({ key: k, ...o }) => (
              <div className="formGrid" key={k}>
                <Options
                  name={`account${k}`}
                  title="Conta"
                  value={o.accountId}
                  options={accountOptions}
                />
                <Options name={`asset${k}`} title="Ativo" value={o.assetId} options={assetOptions} />
                <DecimalInput
                  title="Quantidade inicial"
                  name={`qty${k}`}
                  defaultValue={o.quantity}
                  required
                />
                <DecimalInput
                  title="Custo total (R$)"
                  name={`cost${k}`}
                  defaultValue={o.cost}
                  required
                />
                <button
                  type="button"
                  className="link"
                  onClick={() => setOpenings(openings.filter((p) => p.key !== k))}
                >
                  <Trash2 size={15} />
                  Remover abertura
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn"
              disabled={!assets.length || !accounts.length}
              onClick={() =>
                setOpenings([
                  ...openings,
                  {
                    key: crypto.randomUUID(),
                    accountId: accounts[0].id,
                    assetId: assets[0].id,
                    quantity: '',
                    cost: '',
                  },
                ])
              }
            >
              <Plus size={16} />
              Adicionar abertura
            </button>
            <p>Principal de DARF diferido do ano anterior</p>
            <p className="hint">
              Somente saldo abaixo de R$ 10 por código, sem juros ou multas. Não informe DARF em atraso.
            </p>
            <div className="formGrid">
              <DecimalInput
                title="Código 6015"
                name="previous6015"
                defaultValue={settings.deferred?.previous6015}
              />
              <DecimalInput
                title="Código 4600"
                name="previous4600"
                defaultValue={settings.deferred?.previous4600}
              />
            </div>
            <p>Prejuízos a compensar (R$)</p>
            <p className="hint">
              Informe os saldos como valores positivos. Digite 0 se confirmou que não há prejuízo.
            </p>
            <div className="formGrid">
              {losses.map((k) => (
                <DecimalInput
                  key={k}
                  title={groups[k]}
                  name={`loss${k}`}
                  defaultValue={settings.losses[k]}
                />
              ))}
            </div>
          </details>
          <details>
            <summary>Retenções e pagamentos mensais</summary>
            <p className="hint">
              Use reais, por competência. Para IRRF confirmado sem retenção, digite 0. Em pagamentos,
              registre só o principal, sem multa ou juros.
            </p>
            {months.slice(1).map((m, i) => {
              const prev = settings.months.find((v) => v.month === i + 1)
              return (
                <details key={m}>
                  <summary>
                    {m}
                    {prev ? ' · informado' : ''}
                  </summary>
                  <div className="formGrid">
                    {(Object.keys(monthFields) as (keyof typeof monthFields)[]).map((k) => (
                      <DecimalInput
                        key={k}
                        title={monthFields[k]}
                        name={`m${i + 1}${k}`}
                        defaultValue={prev?.[k]}
                      />
                    ))}
                  </div>
                </details>
              )
            })}
          </details>
          <details>
            <summary>Complementos por lançamento ({extras.length})</summary>
            <p className="hint">
              Para valores em USD, use a PTAX de venda de fechamento da data do fato ou informe o bruto
              fiscal documentado em reais. Para o imposto estrangeiro, converta pela compra na data de
              pagamento e verifique tratado ou reciprocidade.
            </p>
            <button className="btn" type="button" onClick={searchRates}>
              Sugerir PTAX para lacunas de {year}
            </button>
            {suggested && (
              <p role="status" className="hint">
                {suggested}
              </p>
            )}
            <label>
              Buscar operação
              <input
                type="search"
                placeholder="Data, ativo, conta ou ID"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <label>
              Adicionar complemento
              <select value="" onChange={(e) => setExtras([...extras, { eventId: e.target.value }])}>
                <option value="" disabled>
                  Selecione entre os 100 primeiros resultados
                </option>
                {available.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.label}
                  </option>
                ))}
              </select>
            </label>
            {extras.map(({ eventId: id, ...extra }) => {
              const e = eventInfo.find((v) => v.id === id)
              return (
                <div className="formGrid" key={id}>
                  <strong className="full">{e?.label ?? id}</strong>
                  <DecimalInput title="Bruto fiscal (R$)" name={`${id}brl`} defaultValue={extra.brl} />
                  {e?.currency === 'USD' && (
                    <DecimalInput
                      title="Ou PTAX fiscal (R$/USD)"
                      name={`${id}fx`}
                      defaultValue={extra.fx}
                    />
                  )}
                  {e && ['DIVIDEND', 'INTEREST'].includes(e.type) && (
                    <Options
                      title="Natureza conforme informe"
                      name={`${id}nature`}
                      value={extra.nature}
                      empty="A confirmar"
                      options={selectPairs({
                        EXEMPT: 'Rendimento isento',
                        TAXABLE: 'Rendimento tributável',
                        AMORTIZATION: 'Amortização',
                      })}
                    />
                  )}
                  {e && ['DIVIDEND', 'INTEREST'].includes(e.type) && (
                    <DecimalInput
                      title="IRRF da distribuição no Brasil (R$)"
                      name={`${id}incomeIR`}
                      defaultValue={extra.incomeIR}
                    />
                  )}
                  <DecimalInput
                    title="Imposto no exterior (R$)"
                    name={`${id}foreignTax`}
                    defaultValue={extra.foreignTax}
                  />
                  <label className="check">
                    <input type="checkbox" name={`${id}credit`} defaultChecked={extra.creditAllowed} />
                    Crédito permitido e não reembolsável
                  </label>
                  <button
                    className="link"
                    type="button"
                    onClick={() => setExtras(extras.filter((e) => e.eventId !== id))}
                  >
                    Remover complemento
                  </button>
                </div>
              )
            })}
          </details>
        </fieldset>
        {preview && (
          <>
            <p>
              Confira antes de salvar. A versão {revision + 1} preservará as anteriores, inclusive se
              ainda houver pendências.
            </p>
            <div className="taxReview sensitive">
              {preview.differences.map((d) => (
                <p key={d}>{d}</p>
              ))}
              {preview.report.issues.map((d) => (
                <p className="warn" key={d}>
                  {d}
                </p>
              ))}
              {preview.report.bills.map((b) => (
                <p key={b.code + b.month}>
                  {months[b.month]} • {b.code} • {day(b.deadline)} • saldo {brl(b.balance)}
                </p>
              ))}
              {preview.report.assessments.map((a) => (
                <p key={a.group + a.month}>
                  {groups[a.group]} · {a.group === 'foreign' ? 'Anual' : months[a.month]} · Resultado{' '}
                  {brl(a.result)} · IR {brl(a.due)} {a.issues.join(' ')}
                </p>
              ))}
              {preview.report.obligations.map((o) => (
                <p key={o.month}>
                  {o.regime} · {months[o.month]} ·{' '}
                  {o.required === null ? 'Pendente' : o.required ? 'Informar' : 'Sem obrigação da PF'} ·{' '}
                  {brl(o.volume)}
                </p>
              ))}
              <details>
                <summary>Conferir todos os dados informados</summary>
                <p>
                  Residência: {preview.settings.resident ? 'confirmada' : 'pendente'} · Cobertura:{' '}
                  {preview.settings.complete ? 'conferida' : 'parcial'}
                </p>
                {preview.settings.accounts.map((a) => (
                  <p key={a.accountId}>
                    {account(a.accountId)?.name}: {a.country} · {a.custody}
                  </p>
                ))}
                {preview.settings.assets.map((a) => (
                  <p key={a.assetId}>
                    {asset(a.assetId)?.ticker}: {kinds[a.kind]}
                  </p>
                ))}
                {preview.settings.openings.map((o) => (
                  <p key={o.accountId + o.assetId}>
                    {account(o.accountId)?.name} • {asset(o.assetId)?.ticker} • {o.quantity} •{' '}
                    {brl(o.cost)}
                  </p>
                ))}
                {preview.settings.deferred && (
                  <p>
                    Diferido de {year - 1} · 6015: {brl(preview.settings.deferred.previous6015 ?? null)}{' '}
                    · 4600: {brl(preview.settings.deferred.previous4600 ?? null)}
                  </p>
                )}
                {losses.map((k) => (
                  <p key={k}>
                    Perdas • {groups[k]}: {brl(preview.settings.losses[k] ?? null)}
                  </p>
                ))}
                {preview.settings.months.map((m) => (
                  <p key={m.month}>
                    {months[m.month]}:{' '}
                    {Object.entries(monthFields)
                      .map(([k, v]) => {
                        const n = m[k as keyof typeof monthFields]
                        return n ? `${v}: ${brl(n)}` : null
                      })
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                ))}
                {preview.settings.events.map((e) => (
                  <p key={e.eventId}>
                    {eventInfo.find((v) => v.id === e.eventId)?.label} · {e.nature} · Bruto{' '}
                    {brl(e.brl ?? null)} · Câmbio {e.fx ?? '—'} · IRRF {brl(e.incomeIR ?? null)} ·
                    Imposto no exterior {brl(e.foreignTax ?? null)} · Crédito{' '}
                    {e.creditAllowed ? 'sim' : 'não'}
                  </p>
                ))}
              </details>
            </div>
            <label>
              Motivo da versão
              <input
                name="reason"
                maxLength={500}
                required
                placeholder="Ex.: conferência com notas de corretagem"
              />
            </label>
            <label className="check">
              <input type="checkbox" required />
              Revisei e confirmo estes dados fiscais.
            </label>
          </>
        )}
        {error && (
          <p role="alert" className="formError negative">
            {error}
          </p>
        )}
        <div className="formEnd">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              if (preview) {
                setPreview(undefined)
                setError('')
              } else close()
            }}
          >
            {preview ? 'Voltar' : 'Cancelar'}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Processando…' : preview ? 'Confirmar versão' : 'Revisar apuração'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
