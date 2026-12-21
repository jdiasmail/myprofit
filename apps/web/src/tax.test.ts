import {
  type Data,
  type PtaxReference,
  type TaxSettings,
  type TaxView,
  taxReport,
} from '@carteira/domain'
import { expect, it } from 'vitest'
import { fiscalCsv } from '../app/tax-format'
import { priorDraft, suggestRates } from '../app/tax-suggestions'

function fixture() {
  const data: Data = {
    events: [
      {
        id: 'e',
        source: 'manual',
        type: 'BUY',
        at: '2025-05-16T12:00:00Z',
        currency: 'USD',
        assetId: 'a',
        accountId: 'c',
        quantity: '1',
        gross: '45.123456789123456789',
      },
    ],
    prices: [],
    holdings: [],
    assets: [{ id: 'a', kind: 'ETF', ticker: 'TEST', name: 'Teste', currency: 'USD', market: 'Teste' }],
    accounts: [{ id: 'c', name: '@Conta', broker: '=Teste;"nome"' }],
  }
  const settings: TaxSettings = {
    complete: true,
    resident: true,
    accounts: [{ accountId: 'c', country: 'US', custody: 'FOREIGN' }],
    assets: [{ assetId: 'a', kind: 'FOREIGN' }],
    losses: { foreign: '123' },
    months: [{ month: 1, paid6015: '5' }],
    events: [],
    openings: [],
  }
  const view: TaxView = {
    settings,
    report: taxReport(data, 2025, settings),
    changed: false,
    revision: 1,
    history: [],
    differences: [],
    token: '',
  }
  return { data, view }
}
it('sugere apenas venda PTAX da data fiscal sem sobrescrever complemento, nem aceitar data anterior', () => {
  const { view } = fixture()
  const quote: PtaxReference = {
    requestedDate: '2025-05-16',
    effectiveDate: '2025-05-16',
    quality: 'CONFIRMED',
    bulletin: 'Fechamento',
    source: 'BCB/PTAX',
    buy: '5',
    sell: '6',
    side: 'buy',
    brlPerUsd: '5',
    previous: false,
    quotedAt: '2025-05-16T16:00:00Z',
    collectedAt: '2025-05-16T16:00:00Z',
  }
  expect(suggestRates(view, [], [quote])).toEqual([{ eventId: 'e', fx: '6' }])
  expect(suggestRates(view, [{ eventId: 'e', brl: '1' }], [quote])).toEqual([])
  expect(suggestRates(view, [], [{ ...quote, previous: true }])).toEqual([])
  expect(suggestRates(view, [], [{ ...quote, effectiveDate: '2025-05-15' }])).toEqual([])
})
it('sugestões de abertura excluem saldos desconhecidos e não copiam confirmações ou pagamentos', () => {
  const { data, view } = fixture()
  expect(priorDraft(view)?.openings).toEqual([])
  view.settings.events = [{ eventId: 'e', fx: '5' }]
  view.report = taxReport(data, 2025, view.settings)
  expect(priorDraft(view)).toMatchObject({
    resident: false,
    complete: false,
    months: [],
    events: [],
    losses: { foreign: '123' },
    openings: [{ quantity: '1', cost: '225.617283945617283945' }],
  })
  expect(priorDraft({ ...view, changed: true })).toBeNull()
  expect(priorDraft({ ...view, revision: 0 })).toBeNull()
})
it('CSV preserva precisão, escapa aspas e protege nomes que uma planilha trataria como fórmulas', () => {
  const { data, view } = fixture()
  const csv = fiscalCsv(view, data.assets, data.accounts)
  expect(csv).toContain('45,123456789123456789')
  expect(csv).toContain(`"'=Teste;""nome"""`)
  expect(csv).toContain(`"'@Conta"`)
  expect(csv).toContain('Pendente')
})
