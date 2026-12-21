import { conversionAmount, executedFx, inKindFeeValue } from './exchange-values.ts'
import { convert, D, type Money, minus, plus, str, zero } from './math.ts'
import {
  type Asset,
  type Base,
  type Data,
  type EventInput,
  isSettlementAsset,
  type Price,
  settlementCurrency,
} from './types.ts'

export type ExchangeInput = {
  accountId: string
  at: string
  fromAssetId: string
  fromQuantity: string
  toAssetId: string
  toQuantity: string
  currency: Base
  gross?: string
  priceSource?: string
  fee?: string | null
  feeAssetId?: string
  feePrice?: string
  feePriceSource?: string
  fx?: string
  fxPolicy?: 'none' | 'exact' | 'previous'
  fxSide?: 'buy' | 'sell'
}

type Reference = { fx: string; metadata: Record<string, string> } | null
type Valuation = {
  amount: string
  source: string
  at?: string
  quality: 'CONFIRMED' | 'ESTIMATED'
  assetId?: string
  nativeCurrency?: Base
  conversionFx?: string
}

export class ExchangeError extends Error {}

const brasiliaDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' })

function currentMark(data: Data, assetId: string, at: string): Price | undefined {
  const day = brasiliaDay.format(new Date(at))
  // Uma marca anterior a um desdobramento não é cotação da unidade entregue.
  const factorDate = data.events.reduce(
    (latest, row) =>
      row.assetId === assetId &&
      row.at <= at &&
      ['SPLIT', 'REVERSE_SPLIT', 'CORPORATE_ACTION'].includes(row.type) &&
      row.at > latest
        ? row.at
        : latest,
    '',
  )
  return data.prices.reduce<Price | undefined>((latest, row) => {
    if (
      row.assetId !== assetId ||
      row.kind === 'NAV' ||
      row.at > at ||
      row.at < factorDate ||
      (latest && row.at < latest.at) ||
      brasiliaDay.format(new Date(row.at)) !== day
    )
      return latest
    return row
  }, undefined)
}

// Na fronteira do ledger, a mesma precisão de qualquer entrada manual.
function ledgerAmount(value: Money): string | undefined {
  if (value === null) return undefined
  const amount = value.toDecimalPlaces(24).toFixed()
  return /^\d{1,24}(?:\.\d{1,24})?$/.test(amount) && (value.isZero() || amount !== '0')
    ? amount
    : undefined
}

function markValue(
  data: Data,
  asset: Asset,
  at: string,
  quantity: string,
  currency: Base,
  fx?: string,
): Valuation | undefined {
  const price = currentMark(data, asset.id, at)
  if (!price) return undefined
  const conversionFx = price.currency !== currency ? (fx ?? price.fx) : undefined
  const amount = ledgerAmount(
    convert(new D(price.price).mul(quantity), price.currency, currency, conversionFx),
  )
  return amount === undefined
    ? undefined
    : {
        amount,
        source: price.source,
        at: price.at,
        quality: price.quality ?? 'CONFIRMED',
        assetId: asset.id,
        nativeCurrency: price.currency,
        conversionFx,
      }
}

function sameSecurity(a: Asset, b: Asset) {
  const keys = { isin: /^[A-Z]{2}[A-Z0-9]{9}\d$/, cusip: /^[A-Z0-9*@#]{8}\d$/ }
  for (const [key, format] of Object.entries(keys)) {
    const one = a.identifiers?.[key]?.trim().toUpperCase()
    const other = b.identifiers?.[key]?.trim().toUpperCase()
    if (one && one === other && format.test(one)) return true
  }
  return false
}

export function exchangeEvent(data: Data, input: ExchangeInput, reference: Reference): EventInput {
  const from = data.assets.find((asset) => asset.id === input.fromAssetId)
  const to = data.assets.find((asset) => asset.id === input.toAssetId)
  const payer = data.assets.find((asset) => asset.id === input.feeAssetId)
  if (!from || !to || (input.feeAssetId && !payer))
    throw new ExchangeError('Ativo não cadastrado nesta carteira.')
  const fromCash = settlementCurrency(from)
  const toCash = settlementCurrency(to)
  const fromMoney = isSettlementAsset(from, from.currency)
  const toMoney = isSettlementAsset(to, to.currency)
  const bothMoney = fromMoney && toMoney
  if (from.id === to.id || sameSecurity(from, to) || (bothMoney && from.currency === to.currency))
    throw new ExchangeError('Escolha instrumentos diferentes para entregar e receber.')

  let type: EventInput['type'] = 'SWAP'
  if (fromCash && toCash) type = 'FX_CONVERSION'
  else if (fromCash && !toMoney) type = 'BUY'
  else if (toCash && !fromMoney) type = 'SELL'
  const fx = input.fx ?? reference?.fx
  const currency = fromCash ?? toCash ?? input.currency
  const cashId = type === 'BUY' ? from.id : type === 'SELL' ? to.id : undefined
  const event: EventInput = {
    accountId: input.accountId,
    at: input.at,
    type,
    assetId: type === 'BUY' ? to.id : from.id,
    quantity: type === 'BUY' ? input.toQuantity : input.fromQuantity,
    currency,
    fx,
    fee: input.fee,
    feeAssetId: input.feeAssetId === cashId ? undefined : input.feeAssetId,
    toAssetId: cashId ? undefined : to.id,
    toQuantity: cashId ? undefined : input.toQuantity,
  }
  const metadata: Record<string, string> = { ...(input.fx ? {} : reference?.metadata) }
  if (input.fx) metadata.fxSource = 'Informado na operação'
  if (cashId) {
    metadata.cashAssetId = cashId
    if (type === 'SELL' && !event.feeAssetId && new D(input.fee ?? '0').gt(input.toQuantity))
      throw new ExchangeError('A taxa em caixa não pode superar o valor bruto recebido na venda.')
  }
  const monetaryAmount =
    bothMoney && (fromCash ? input.fromQuantity : toCash ? input.toQuantity : undefined)
  if ((type !== 'SWAP' || monetaryAmount) && input.gross !== undefined)
    throw new ExchangeError('O valor bruto desta operação vem dos montantes negociados.')
  let valuation: Valuation | undefined
  if (type === 'SWAP') {
    const knownAmount = monetaryAmount || input.gross
    const knownSource = monetaryAmount ? 'Montantes da execução informados' : input.priceSource
    valuation =
      knownAmount !== undefined && knownSource
        ? { amount: knownAmount, source: knownSource, at: input.at, quality: 'CONFIRMED' }
        : (markValue(data, from, input.at, input.fromQuantity, currency, fx) ??
          markValue(data, to, input.at, input.toQuantity, currency, fx))
  }
  event.gross =
    type === 'BUY' ? input.fromQuantity : type === 'SELL' ? input.toQuantity : valuation?.amount
  const executionRate = executedFx(event)
  if (executionRate !== null) metadata.executedFx = executionRate.toFixed()
  if (type !== 'SWAP') metadata.exchangePriceSource = 'Montantes da execução informados'
  if (valuation) {
    metadata.exchangePriceSource = valuation.source
    metadata.exchangePriceQuality = valuation.quality
    if (valuation.at) metadata.exchangePriceAt = valuation.at
    if (valuation.assetId) metadata.exchangePriceAssetId = valuation.assetId
    if (valuation.nativeCurrency) metadata.exchangePriceCurrency = valuation.nativeCurrency
    if (valuation.conversionFx) metadata.exchangePriceFx = valuation.conversionFx
  }

  if (payer && input.fee && new D(input.fee).gt(0)) {
    const payerCurrency = settlementCurrency(payer)
    if (
      type !== 'FX_CONVERSION' &&
      payerCurrency === currency &&
      input.feePrice !== undefined &&
      !new D(input.feePrice).eq(1)
    )
      throw new ExchangeError('O preço do caixa usado na taxa é 1 na própria moeda.')
    if (payer.id === cashId || (type === 'FX_CONVERSION' && payerCurrency)) {
      if (input.feePrice !== undefined)
        throw new ExchangeError('A taxa em caixa usa a moeda do ativo e os montantes da execução.')
      metadata.exchangeFeeSource = 'Moeda da taxa e montantes da execução'
    } else {
      const priceFromTrade = payer.id === from.id || payer.id === to.id
      const units = payer.id === from.id ? input.fromQuantity : input.toQuantity
      const amount =
        priceFromTrade && event.gross !== undefined
          ? ledgerAmount(new D(event.gross).div(units))
          : undefined
      const feeMark: Valuation | undefined =
        input.feePrice !== undefined && input.feePriceSource
          ? { amount: input.feePrice, source: input.feePriceSource, at: input.at, quality: 'CONFIRMED' }
          : payerCurrency === currency
            ? { amount: '1', source: 'Moeda da taxa', at: input.at, quality: 'CONFIRMED' }
            : (markValue(data, payer, input.at, '1', currency, fx) ??
              (amount !== undefined
                ? {
                    amount,
                    source: metadata.exchangePriceSource,
                    at: metadata.exchangePriceAt ?? input.at,
                    quality: valuation?.quality ?? 'CONFIRMED',
                  }
                : undefined))
      if (feeMark) {
        event.feePrice = feeMark.amount
        metadata.exchangeFeeSource = feeMark.source
        metadata.exchangeFeeQuality = feeMark.quality
        if (feeMark.at) metadata.exchangeFeeAt = feeMark.at
        if (feeMark.nativeCurrency) metadata.exchangeFeeCurrency = feeMark.nativeCurrency
        if (feeMark.conversionFx) metadata.exchangeFeeFx = feeMark.conversionFx
      }
    }
  }
  event.metadata = metadata
  return event
}

export function exchangeValuation(event: EventInput, payer: Asset | undefined, base: Base) {
  const gross =
    event.type === 'FX_CONVERSION'
      ? conversionAmount(event, base)
      : convert(event.gross === undefined ? null : new D(event.gross), event.currency, base, event.fx)
  const fee = event.feeAssetId
    ? inKindFeeValue(event, payer, base)
    : convert(new D(event.fee ?? '0'), event.currency, base, event.fx)
  const net = (event.type === 'BUY' ? plus : minus)(gross, fee)
  return {
    gross: str(gross),
    fee: str(fee),
    net: str(net),
    feeExpense: event.feeAssetId ? str(fee) : '0',
    pricingPending: gross === null || fee === null,
  }
}

export function exchangeRatio(input: ExchangeInput) {
  return new D(input.toQuantity).div(input.fromQuantity).toFixed()
}

export function valueSum(values: (string | null)[]) {
  return str(values.reduce<Money>((sum, value) => plus(sum, value === null ? null : new D(value)), zero))
}

export function subtractValues(a: string | null, b: string | null) {
  return a === null || b === null ? null : str(new D(a).minus(b))
}

export function worsensBalance(after: string, before: string) {
  const balance = new D(after)
  return balance.lt(0) && balance.lt(before)
}
