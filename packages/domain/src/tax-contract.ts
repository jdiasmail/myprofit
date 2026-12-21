export type TaxKind = 'STOCK' | 'ETF' | 'BDR' | 'FII' | 'CRYPTO' | 'FOREIGN' | 'OTHER'
export type TaxGroup = 'common' | 'dayTrade' | 'fii' | 'foreign' | 'crypto' | 'exempt' | 'other'
export type TaxSettings = {
  resident: boolean
  complete: boolean
  accounts: { accountId: string; country: string; custody: 'BR' | 'FOREIGN' | 'SELF' }[]
  assets: { assetId: string; kind: TaxKind }[]
  openings: { assetId: string; accountId: string; quantity: string; cost: string }[]
  deferred?: { previous6015?: string; previous4600?: string }
  losses: { common?: string; dayTrade?: string; fii?: string; foreign?: string }
  months: {
    month: number
    commonIR?: string
    dayIR?: string
    fiiIR?: string
    paid6015?: string
    paidCrypto?: string
  }[]
  events: {
    eventId: string
    fx?: string
    incomeIR?: string
    foreignTax?: string
    creditAllowed?: boolean
    nature?: 'EXEMPT' | 'TAXABLE' | 'AMORTIZATION'
    brl?: string
  }[]
}
export type TaxRow = {
  eventIds: string[]
  date: string
  accountId: string
  assetId: string
  group: TaxGroup
  type: string
  quantity: string
  currency: string
  original: string | null
  fx: string | null
  source: string
  gross: string | null
  cost: string | null
  fees: string | null
  result: string | null
  rule: string
  issues: string[]
}
export type TaxAssessment = {
  month: number
  group: TaxGroup
  sales: string | null
  result: string | null
  offset: string | null
  loss: string | null
  base: string | null
  tax: string | null
  withheld: string | null
  credit: string | null
  due: string | null
  code: string | null
  deadline: string | null
  rule: string
  issues: string[]
}
export type TaxBill = {
  month: number
  code: string
  deadline: string
  tax: string | null
  carried: string | null
  deferred: string | null
  paid: string | null
  balance: string | null
  issues: string[]
}
export type TaxPosition = {
  assetId: string
  accountId: string
  openingQuantity: string | null
  openingCost: string | null
  quantity: string
  cost: string | null
  issues: string[]
}
export type TaxObligation = {
  month: number
  regime: string
  limit: string
  volume: string | null
  required: boolean | null
  responsible: string
  deadline: string
  eventIds: string[]
  issues: string[]
}
export type TaxField = {
  form: string
  code: string
  field: string
  description: string
  value: string | null
  issues: string[]
}
export type TaxReport = {
  year: number
  version: string
  issues: string[]
  rows: TaxRow[]
  assessments: TaxAssessment[]
  bills: TaxBill[]
  positions: TaxPosition[]
  obligations: TaxObligation[]
  declaration: TaxField[]
}
export type TaxView = {
  settings: TaxSettings
  report: TaxReport
  token: string
  revision: number
  changed: boolean
  differences: string[]
  history: { revision: number; at: string; reason: string }[]
}
export type TaxPreview = { year: number; settings: TaxSettings; revision: number }
export type TaxConfirm = TaxPreview & {
  token: string
  confirmed: true
  reason: string
  idempotencyKey: string
}
