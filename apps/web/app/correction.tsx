import {
  cashEventCurrency,
  type Event,
  isSettlementAsset,
  settlementCurrency,
} from '@carteira/domain/types'
import { type FormEvent, useState } from 'react'
import { Field, Options } from './form-controls'
import { D, labels, usePortfolio } from './ui'

const decimalFields = new Set([
  'quantity',
  'toQuantity',
  'price',
  'gross',
  'fee',
  'feePrice',
  'fx',
  'reportedQuantity',
  'reportedAverage',
])
const cashTypes = ['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE', 'TAX']

export function Correction({ event, close }: { event: Event; close: () => void }) {
  const { accounts, assets, save } = usePortfolio()
  const [currency, setCurrency] = useState<string>(event.currency)
  const [assetId, setAssetId] = useState(event.assetId)
  const [feeAssetId, setFeeAssetId] = useState(event.feeAssetId ?? '')
  const native = cashEventCurrency(
    assets.find((a) => a.id === assetId),
    event.type,
  )
  // Uma operação antiga expressa em outra moeda mantém a denominação original.
  const nominal = assetId !== event.assetId || native === event.currency ? native : undefined
  const nominalFee =
    event.type !== 'FX_CONVERSION' &&
    settlementCurrency(assets.find((a) => a.id === feeAssetId)) === (nominal ?? currency)
  const correctingUnit =
    nominal &&
    event.assetId === assetId &&
    ((event.price !== undefined && !new D(event.price).eq(1)) ||
      (event.gross !== undefined && !new D(event.gross).eq(new D(event.quantity).abs())))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const accountOptions = accounts.map((a): [string, string] => [a.id, `${a.name} · ${a.broker}`])
  const assetOptions = assets.map((a): [string, string] => [a.id, `${a.ticker} · ${a.market}`])
  const cashOptions = assets
    .filter((a) => a.id !== assetId && isSettlementAsset(a, nominal ?? currency))
    .map((a): [string, string] => [a.id, `${a.ticker} · ${a.name}`])
  const at = new Date(event.at)
  const local = new Date(at.getTime() - at.getTimezoneOffset() * 60000).toISOString().slice(0, -1)

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const form = new FormData(e.currentTarget)
    const { reason, ...values } = Object.fromEntries(form)
    const previous = { ...event, cashAssetId: event.metadata?.cashAssetId }
    setBusy(true)
    setError('')
    try {
      const changes: Record<string, string | null> = {}
      for (const [key, raw] of Object.entries(values)) {
        if (typeof raw !== 'string') continue
        let value = raw.trim()
        if (key === 'at') {
          const wallTime = new Date(`${value}Z`).toISOString().slice(0, -1)
          value = wallTime === local ? event.at : new Date(value).toISOString()
        } else if (decimalFields.has(key)) value = value.replace(',', '.')
        if ((value || undefined) !== (previous[key as keyof typeof previous] ?? undefined))
          changes[key] = value || null
      }
      await save('events/correct', { id: event.id, reason, changes })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar a correção.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit}>
      <fieldset className="formGrid" disabled={busy}>
        {['BUY', 'SELL'].includes(event.type) ? (
          <Options
            name="type"
            title="Operação"
            value={event.type}
            options={[
              ['BUY', labels.BUY],
              ['SELL', labels.SELL],
            ]}
          />
        ) : (
          <p className="full">{labels[event.type]}</p>
        )}
        <label>
          Data e hora local
          <input type="datetime-local" name="at" defaultValue={local} step="0.001" required />
        </label>
        <Options
          name="accountId"
          title="Conta de origem"
          value={event.accountId}
          options={accountOptions}
        />
        <Options
          name="assetId"
          title="Ativo"
          value={event.assetId}
          options={assetOptions}
          change={setAssetId}
        />
        <Field
          name="quantity"
          title="Quantidade"
          value={event.quantity}
          required
          dec
          signed={event.type === 'ADJUSTMENT'}
        />
        {nominal ? (
          <div className="hint">
            <input type="hidden" name="currency" value={nominal} />
            <input type="hidden" name="price" value="1" />
            <input type="hidden" name="gross" value="" />
            Caixa em {nominal} · valor unitário 1. O bruto acompanha a quantidade.
          </div>
        ) : (
          <Options
            name="currency"
            title="Moeda"
            value={currency}
            options={['USD', 'BRL']}
            change={setCurrency}
          />
        )}
        {correctingUnit && (
          <label className="full check warn">
            <input type="checkbox" required />O valor original diverge do nominal. Confirmo o recálculo
            com preço 1.
          </label>
        )}
        {event.toAccountId && (
          <Options
            name="toAccountId"
            title="Conta de destino"
            value={event.toAccountId}
            options={accountOptions}
          />
        )}
        {event.toAssetId && (
          <>
            <Options
              name="toAssetId"
              title="Ativo recebido"
              value={event.toAssetId}
              options={assetOptions}
            />
            <Field name="toQuantity" title="Quantidade recebida" value={event.toQuantity} required dec />
          </>
        )}
        {!nominal && event.type !== 'FX_CONVERSION' && (
          <>
            <Field name="price" title="Preço unitário" value={event.price} dec />
            <Field name="gross" title="Ou valor bruto" value={event.gross} dec />
          </>
        )}
        {cashTypes.includes(event.type) && (
          <Options
            name="cashAssetId"
            title="Liquidar em caixa"
            options={cashOptions}
            value={event.metadata?.cashAssetId}
            empty="Não movimentar caixa"
          />
        )}
        <Field name="fee" title="Taxa (em branco = zero)" value={event.fee ?? undefined} dec />
        <Options
          name="feeAssetId"
          title="Ativo da taxa"
          value={feeAssetId}
          change={setFeeAssetId}
          options={assetOptions}
          empty="Moeda da operação"
        />
        {nominalFee ? (
          <input type="hidden" name="feePrice" value={event.feePrice === undefined ? '' : '1'} />
        ) : (
          <Field name="feePrice" title="Cotação do ativo da taxa" value={event.feePrice} dec />
        )}
        <Field name="fx" title="Câmbio histórico (R$ por US$)" value={event.fx} dec />
        {event.metadata?.fxReference && (
          <small className="full">
            Mudar a data descarta a referência PTAX anterior. Informe o câmbio aplicável, se souber.
          </small>
        )}
        <details className="full">
          <summary>Conferir com o extrato (opcional)</summary>
          <div className="formGrid">
            <Field
              name="reportedQuantity"
              title="Saldo após a operação"
              value={event.reportedQuantity}
              dec
              signed
            />
            <Field
              name="reportedAverage"
              title="Preço médio após a operação"
              value={event.reportedAverage}
              dec
            />
          </div>
        </details>
        <label className="full">
          Observação
          <textarea
            name="note"
            defaultValue={event.note}
            maxLength={1000}
            required={event.type === 'ADJUSTMENT'}
          />
        </label>
        <label className="full">
          Motivo da correção
          <input name="reason" placeholder="Ex.: erro de digitação" required maxLength={1000} />
        </label>
        <small className="full">
          Ao salvar, o original será estornado e ficará na auditoria. Só o registro corrigido entrará nos
          cálculos.
        </small>
      </fieldset>
      {error && (
        <p role="alert" className="negative formError">
          {error}
        </p>
      )}
      <div className="formEnd">
        <button className="btn" type="button" disabled={busy} onClick={close}>
          Cancelar
        </button>
        <button className="btn primary" type="submit" disabled={busy}>
          {busy ? 'Salvando…' : 'Salvar correção'}
        </button>
      </div>
    </form>
  )
}
