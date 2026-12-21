import { type Base, isSettlementAsset, type PtaxReference } from '@carteira/domain/types'
import { ArrowRight } from 'lucide-react'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { AssetPicker } from './catalog'
import { DecimalInput, Field, now, Options } from './form-controls'
import { PtaxField, type PtaxPolicy, PtaxProvenance } from './ptax'
import { type Action, D, Facts, format, labels, money, request, usePortfolio } from './ui'

type MoneySet = {
  gross: string | null
  net: string | null
  costReleased: string | null
  realized: string | null
  feeExpense: string | null
  realizedAfterFees: string | null
}
type Preview = {
  type: 'BUY' | 'SELL' | 'SWAP' | 'FX_CONVERSION'
  canConfirm: boolean
  warnings: string[]
  pricingPending: boolean
  exchangeRatio: string
  executedFx: string | null
  currency: Base
  gross: string | null
  net: string | null
  feeValue: string | null
  source: string | null
  priceAt: string | null
  priceQuality: string | null
  fx: string | null
  fxSource: string | null
  feeSource: string | null
  feePriceAt: string | null
  feePriceQuality: string | null
  fxReference?: PtaxReference | null
  valuations: Record<Base, MoneySet>
  balances: {
    assetId: string
    available: string
    after: string
    insufficient: boolean
    laterInsufficient?: boolean
  }[]
  previewToken: string
}
const decimalFields = new Set(['fromQuantity', 'toQuantity', 'gross', 'fee', 'feePrice', 'fx'])

export function Exchange({ action, close }: { action: Action; close: () => void }) {
  const { accounts, asset, base, save } = usePortfolio()
  const [from, setFrom] = useState(action.assetId ?? '')
  const [to, setTo] = useState('')
  const [at, setAt] = useState(now)
  const [fairCurrency, setFairCurrency] = useState<string>(base)
  const [feeAsset, setFeeAsset] = useState('')
  const [manual, setManual] = useState('')
  const [policy, setPolicy] = useState<PtaxPolicy | ''>('exact')
  const [price, setPrice] = useState('')
  const [feePrice, setFeePrice] = useState('')
  const [fee, setFee] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<{
    trade: Record<string, string>
    result: Preview
    idempotencyKey: string
  }>()
  const a = asset(from)
  const b = asset(to)
  const fromCash = a && isSettlementAsset(a, a.currency) ? a.currency : ''
  const toCash = b && isSettlementAsset(b, b.currency) ? b.currency : ''
  const fromBase = fromCash === 'USD' || fromCash === 'BRL' ? fromCash : ''
  const toBase = toCash === 'USD' || toCash === 'BRL' ? toCash : ''
  const cash = fromBase || toBase
  const fiatConversion = fromBase && toBase && fromBase !== toBase
  const exchange = a && b && !cash
  const feeInstrument = asset(feeAsset)
  const feeLabel = feeInstrument?.ticker
  const hasFee = /[1-9]/.test(fee)
  const feeCash =
    feeInstrument && isSettlementAsset(feeInstrument, feeInstrument.currency)
      ? feeInstrument.currency
      : ''
  const settlementAsset = fromBase && !toCash ? from : toBase && !fromCash ? to : ''
  const deriveFeePrice =
    feeCash === (cash || fairCurrency) ||
    Boolean(settlementAsset && feeAsset === settlementAsset) ||
    (fiatConversion && (feeCash === 'USD' || feeCash === 'BRL'))
  const preview = pending?.result
  const previewHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!preview) return
    previewHeading.current?.focus({ preventScroll: true })
    previewHeading.current?.closest('dialog')?.scrollTo({ top: 0 })
  }, [preview])
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    setError('')
    setBusy(true)
    try {
      if (pending) {
        if (!pending.result.canConfirm) return
        await save('exchanges/confirm', {
          trade: pending.trade,
          previewToken: pending.result.previewToken,
          idempotencyKey: pending.idempotencyKey,
        })
      } else {
        const trade = Object.fromEntries(
          Array.from(new FormData(e.currentTarget)).flatMap(([key, raw]) => {
            if (typeof raw !== 'string' || !raw.trim()) return []
            const value = raw.trim()
            return [
              [
                key,
                key === 'at'
                  ? new Date(value).toISOString()
                  : decimalFields.has(key)
                    ? value.replace(',', '.')
                    : value,
              ],
            ]
          }),
        )
        const result = await request<Preview>('exchanges/preview', trade)
        setPending({ trade, result, idempotencyKey: crypto.randomUUID() })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível processar a troca.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit}>
      <fieldset className={preview ? 'collapsed' : 'formGrid'} disabled={busy || !!preview}>
        <Options
          name="accountId"
          title="Conta"
          value={action.accountId}
          options={accounts.map((account) => [account.id, `${account.name} · ${account.broker}`])}
        />
        <label>
          Data e hora local
          <input
            type="datetime-local"
            name="at"
            step={1}
            value={at}
            onChange={(e) => setAt(e.target.value)}
            required
          />
        </label>
        <div className="exchangeLeg stack">
          <AssetPicker name="fromAssetId" title="Entrego" value={from} change={setFrom} exclude={to} />
          <Field
            name="fromQuantity"
            title={`Quantidade bruta entregue${a ? ` (${a.ticker})` : ''}`}
            dec
            required
          />
        </div>
        <div className="exchangeLeg stack">
          <AssetPicker name="toAssetId" title="Recebo" value={to} change={setTo} exclude={from} />
          <Field
            name="toQuantity"
            title={`Quantidade bruta recebida${b ? ` (${b.ticker})` : ''}`}
            dec
            required
          />
        </div>
        <p className="hint full">
          Informe as duas quantidades antes das taxas. Registre apenas o que já foi negociado.
        </p>
        {cash ? (
          <input type="hidden" name="currency" value={cash} />
        ) : (
          <Options
            name="currency"
            title="Moeda do valor justo"
            options={['USD', 'BRL']}
            value={fairCurrency}
            change={setFairCurrency}
          />
        )}
        {exchange && (
          <>
            <DecimalInput
              title="Valor justo total (opcional)"
              name="gross"
              value={price}
              onValueChange={setPrice}
            />
            {price.trim() && <Field name="priceSource" title="Fonte do valor justo" required />}
          </>
        )}
        {fiatConversion && (
          <p className="hint full">
            A taxa executada é calculada pelos valores negociados. A PTAX é uma referência separada.
          </p>
        )}
        <DecimalInput
          title={`Taxa${feeLabel ? ` em ${feeLabel}` : ''} (em branco = zero)`}
          name="fee"
          value={fee}
          onValueChange={setFee}
        />
        <AssetPicker
          name="feeAssetId"
          title="Ativo da taxa"
          value={feeAsset}
          change={setFeeAsset}
          required={hasFee}
          empty={hasFee ? 'Selecione o ativo usado na taxa' : 'Sem ativo de taxa declarado'}
        />
        {feeAsset && hasFee && !deriveFeePrice && (
          <>
            <DecimalInput
              title="Cotação unitária do ativo da taxa (opcional)"
              name="feePrice"
              value={feePrice}
              onValueChange={setFeePrice}
            />
            {feePrice.trim() && (
              <Field name="feePriceSource" title="Fonte da cotação da taxa" required />
            )}
          </>
        )}
        <DecimalInput
          title="Câmbio histórico informado (R$ por US$)"
          name="fx"
          value={manual}
          onValueChange={setManual}
        />
        <PtaxField at={at} manual={manual.trim()} policy={policy} change={setPolicy} explicitSkip />
      </fieldset>
      {preview && (
        <div className="stack exchangePreview">
          <h3 className="exchangeBanner" ref={previewHeading} tabIndex={-1} aria-label="Prévia da troca">
            <span>{a?.ticker}</span>
            <ArrowRight size={17} aria-hidden="true" />
            <span>{b?.ticker}</span>
            <small>{labels[preview.type]}</small>
          </h3>
          <dl className="facts">
            <div>
              <dt>Razão de troca</dt>
              <dd>
                {format(preview.exchangeRatio)} {b?.ticker} por {a?.ticker}
              </dd>
            </div>
            <div>
              <dt>Valor bruto</dt>
              <dd className="sensitive">{money(preview.gross, preview.currency)}</dd>
            </div>
            <div>
              <dt>{preview.type === 'BUY' ? 'Desembolso líquido' : 'Valor líquido'}</dt>
              <dd className="sensitive">{money(preview.net, preview.currency)}</dd>
            </div>
            <div>
              <dt>Valor da taxa</dt>
              <dd className="sensitive">{money(preview.feeValue, preview.currency)}</dd>
            </div>
            <div>
              <dt>Fonte de avaliação</dt>
              <dd>
                {preview.source ?? '—'}
                {preview.priceAt && ` · ${new Date(preview.priceAt).toLocaleString('pt-BR')}`}
                {preview.priceQuality === 'ESTIMATED' && ' · Estimativa'}
              </dd>
            </div>
            {preview.feeSource && (
              <div>
                <dt>Fonte da taxa</dt>
                <dd>
                  {preview.feeSource}
                  {preview.feePriceAt && ` · ${new Date(preview.feePriceAt).toLocaleString('pt-BR')}`}
                  {preview.feePriceQuality === 'ESTIMATED' && ' · Estimativa'}
                </dd>
              </div>
            )}
            {preview.executedFx && (
              <div>
                <dt>Câmbio executado</dt>
                <dd>{format(preview.executedFx, 12)} BRL/USD</dd>
              </div>
            )}
            <div>
              <dt>Câmbio de avaliação</dt>
              <dd>
                {preview.fx ? (
                  <>
                    {format(preview.fx, 8)} BRL/USD ·{' '}
                    {preview.fxReference ? (
                      <PtaxProvenance reference={preview.fxReference} />
                    ) : (
                      preview.fxSource
                    )}
                  </>
                ) : (
                  'Pendente'
                )}
              </dd>
            </div>
          </dl>
          <div className="pair">
            {(['USD', 'BRL'] as const).map((currency) => {
              const v = preview.valuations[currency]
              const rows: [string, string][] = [
                ['Bruto', money(v.gross, currency)],
                ['Líquido', money(v.net, currency)],
                ['Custo baixado', money(v.costReleased, currency)],
                ['Resultado realizado', money(v.realized, currency)],
              ]
              if (v.feeExpense === null || new D(v.feeExpense).gt(0))
                rows.push(
                  ['Despesa da taxa', money(v.feeExpense, currency)],
                  ['Realizado após despesa', money(v.realizedAfterFees, currency)],
                )
              return (
                <section className="ptaxResult" key={currency}>
                  <h2>Equivalentes em {currency}</h2>
                  <Facts rows={rows} />
                </section>
              )
            })}
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Ativo</th>
                  <th>Saldo disponível na data</th>
                  <th>Saldo previsto</th>
                </tr>
              </thead>
              <tbody>
                {preview.balances.map((balance) => (
                  <tr key={balance.assetId}>
                    <td>{asset(balance.assetId)?.ticker ?? balance.assetId}</td>
                    <td className="sensitive">{format(balance.available)}</td>
                    <td className={balance.insufficient ? 'negative sensitive' : 'sensitive'}>
                      {format(balance.after)}
                      {balance.laterInsufficient
                        ? ' · Déficit posterior'
                        : balance.insufficient && ' · Insuficiente'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.pricingPending && (
            <p className="warn">
              Precificação pendente. Os valores que dependem da referência ausente ficam pendentes.
            </p>
          )}
          {preview.warnings.length > 0 && (
            <ul className="exchangeWarnings warn">
              {preview.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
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
          disabled={busy}
          onClick={() => {
            setError('')
            if (pending) setPending(undefined)
            else close()
          }}
        >
          {pending ? 'Voltar' : 'Cancelar'}
        </button>
        <button
          type="submit"
          className="btn primary"
          disabled={busy || !!(preview && !preview.canConfirm)}
        >
          {busy ? 'Processando…' : pending ? 'Confirmar troca' : 'Visualizar prévia'}
        </button>
      </div>
    </form>
  )
}
