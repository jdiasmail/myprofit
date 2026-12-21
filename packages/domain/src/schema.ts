import { z } from 'zod'
import { D as Decimal } from './math.ts'
import { eventTypes } from './types.ts'

const name = z.string().trim().min(1).max(160)
const code = z.string().trim().min(1).max(40)
const currency = z.enum(['USD', 'BRL'])
const at = z.iso.datetime({ offset: true }).transform((v) => new Date(v).toISOString())
const decimal = z.string().refine((v) => /^-?\d{1,24}(?:\.\d{1,24})?$/.test(v), {
  abort: true,
  message: 'Use um valor decimal válido com ponto',
})
const positive = decimal.refine((v) => new Decimal(v).gt(0), 'Deve ser positivo')
const amount = decimal.refine((v) => new Decimal(v).gte(0), 'Não pode ser negativo')
const fields = z.record(name, z.string().max(1024))
export const accountSchema = z.strictObject({ name, broker: name })
export const assetSchema = z.strictObject({
  ticker: code,
  name,
  kind: code,
  currency: code.toUpperCase(),
  market: name,
  identifiers: fields.optional(),
})
export const priceSchema = z.strictObject({
  assetId: name,
  at,
  price: amount,
  currency,
  fx: positive.optional(),
  source: name,
  kind: z.enum(['MARKET', 'NAV']).optional(),
  quality: z.enum(['CONFIRMED', 'ESTIMATED']).optional(),
  delayMinutes: z.int().nonnegative().optional(),
})
export const holdingSchema = z
  .strictObject({
    fundId: name,
    underlyingId: name,
    at,
    source: name,
    mode: z.enum(['UNITS', 'WEIGHT', 'DELTA']),
    value: decimal,
  })
  .refine(
    (h) =>
      h.fundId !== h.underlyingId &&
      (h.mode === 'DELTA' || new Decimal(h.value).gte(0)) &&
      (h.mode !== 'WEIGHT' || new Decimal(h.value).lte(1)),
    'Relação inválida; peso deve estar entre 0 e 1',
  )
export const eventSchema = z
  .strictObject({
    type: z.enum(eventTypes),
    at,
    accountId: name,
    assetId: name,
    quantity: decimal,
    currency,
    price: amount.optional(),
    gross: amount.optional(),
    fx: positive.optional(),
    fee: amount.nullish(),
    feeAssetId: name.optional(),
    feePrice: amount.optional(),
    toAccountId: name.optional(),
    toAssetId: name.optional(),
    toQuantity: positive.optional(),
    externalId: name.optional(),
    note: z.string().trim().min(1).max(1000).optional(),
    reportedQuantity: decimal.optional(),
    reportedAverage: amount.optional(),
    metadata: fields.optional(),
  })
  .superRefine((e, ctx) => {
    const invalid = (message: string) => ctx.addIssue({ code: 'custom', message })
    const qty = new Decimal(e.quantity)
    if (e.metadata?.cashAssetId !== undefined) {
      if (
        !e.metadata.cashAssetId ||
        e.metadata.cashAssetId === e.assetId ||
        !['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE', 'TAX'].includes(e.type)
      )
        invalid('Liquidação em caixa inválida para esta operação')
      if (['BUY', 'SELL'].includes(e.type) && !e.price && !e.gross)
        invalid('Informe o preço ou o valor bruto antes de liquidar em caixa')
    }
    if (e.type === 'ADJUSTMENT') {
      if (!e.note || qty.eq(0)) invalid('Ajuste exige justificativa e quantidade não nula')
    } else if (!qty.gt(0)) invalid('Quantidade deve ser positiva')
    if (e.type === 'TRANSFER' && (!e.toAccountId || e.accountId === e.toAccountId))
      invalid('Escolha outra conta de destino')
    if (e.type !== 'TRANSFER' && e.toAccountId) invalid('Conta de destino somente para transferência')
    if (['SWAP', 'FX_CONVERSION', 'OPTION_EXERCISE'].includes(e.type)) {
      if (!e.toAssetId || e.assetId === e.toAssetId || !e.toQuantity)
        invalid('Informe outro ativo e quantidade de destino')
    } else if (e.toAssetId || e.toQuantity) invalid('Destino não aplicável a este evento')
    if ((e.type === 'SPLIT' && !qty.gt(1)) || (e.type === 'REVERSE_SPLIT' && !qty.lt(1)))
      invalid('Revise o fator multiplicador do desdobramento')
    if (e.feePrice && !e.feeAssetId) invalid('Revise os dados da taxa')
    if (
      e.type === 'FX_CONVERSION' &&
      (e.price || e.gross || (!e.feeAssetId && e.fee && new Decimal(e.fee).gt(0)))
    )
      invalid('Registre os montantes de moeda brutos e, se houver cobrança, indique o ativo da taxa')
    if (
      e.gross &&
      e.price &&
      !qty.abs().mul(e.price).toDecimalPlaces(2).eq(new Decimal(e.gross).toDecimalPlaces(2))
    )
      invalid('Valor bruto incompatível com quantidade e preço')
  })
