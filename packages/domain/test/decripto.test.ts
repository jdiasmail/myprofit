import { describe, expect, it } from 'vitest'
import { cryptoFile } from '../src/decripto.ts'
import { taxReport } from '../src/tax.ts'
import type { TaxSettings, TaxView } from '../src/tax-contract.ts'
import type { EventInput } from '../src/types.ts'
import { ledger, operation } from './fixtures.ts'

const exchange = { cb: { name: 'PengujianCrypton Exchange', url: 'http://www.pengujiancrypton.com.id' } }
function fixture(operations: EventInput[], month = 7, year = 2026) {
  const data = ledger(
    operations.map((e) => ({
      ...e,
      currency: 'BRL',
      at: e.at || `${year}-${String(month).padStart(2, '0')}-29T12:00:00Z`,
    })),
  )
  const settings: TaxSettings = {
    resident: true,
    complete: true,
    accounts: [
      { accountId: 'cb', country: 'ID', custody: 'FOREIGN' },
      { accountId: 'bin', country: 'BR', custody: 'BR' },
    ],
    assets: [],
    openings: [],
    losses: {},
    months: [],
    events: [],
  }
  const view: TaxView = {
    settings,
    report: taxReport(data, year, settings),
    token: '',
    revision: 1,
    changed: false,
    differences: [],
    history: [],
  }
  return { data, view, generate: () => cryptoFile(data, view, month, exchange) }
}

describe('Arquivos mensais do titular em exchange estrangeira', () => {
  it('reproduz os exemplos da Receita, DeCripto cap. 5, registros 0110 e 0210; não inclui a exchange brasileira', () => {
    const f = fixture([
      operation('BUY', '90503.5498632', undefined, { gross: '500874.15', fee: '423.78' }),
      operation('BUY', '1', '155000', { accountId: 'bin' }),
      operation('SWAP', '505.36', undefined, {
        gross: '80246.23',
        fee: '80.25',
        toAssetId: 'bnb',
        toQuantity: '2.897301',
        assetId: 'sol',
        at: '2026-07-03T16:00:00Z',
      }),
    ])
    for (const a of f.data.assets)
      a.ticker =
        ({ btc: 'TUSD', sol: 'SOYCOIN', bnb: 'FLATCOIN' } as Record<string, string>)[a.id] ?? a.ticker
    expect(f.generate()).toEqual({
      issues: [],
      text:
        '0210|03072026|II|80246,23|80,25|FLATCOIN|2,897301|SOYCOIN|505,36||PengujianCrypton Exchange|http://www.pengujiancrypton.com.id|ID\r\n' +
        '0110|29072026|I|500874,15|423,78|TUSD|90503,5498632|PengujianCrypton Exchange|http://www.pengujiancrypton.com.id|ID\r\n',
    })
  })
  it('respeita a versão por competência e preserva a data no fuso fiscal', () => {
    const sale = operation('SELL', '1', '40000', { at: '2026-07-01T02:00:00Z' })
    const f = fixture([sale], 6)
    expect(f.generate().text).toBe(
      '0120|30062026|I|40000,00|0,00|BTC|1|PengujianCrypton Exchange|http://www.pengujiancrypton.com.id|ID\r\n',
    )
    expect(fixture([operation('DEPOSIT', '1', '40000')], 6).generate().text).toMatch(
      /^0410\|29062026\|IV\|0,00\|BTC\|1\|/,
    )
    expect(fixture([operation('BUY', '1', '40000')], 6).generate().text).toBeNull()
    for (const month of [11, 12]) {
      const item = fixture([operation('SELL', '1', '40000')], month)
      item.data.assets[0].ticker = 'TESTSYMBOL11'
      expect(Boolean(item.generate().text)).toBe(month === 12)
    }
  })
  it('não gera arquivo parcial, acima da precisão, com duplicidade ou memória desatualizada', () => {
    const buy = operation('BUY', '1', '40000')
    for (const other of [
      operation('BUY', '0.00000000001', '1'),
      operation('WITHDRAWAL', '1', '100'),
      operation('BUY', '1', '1000000000000'),
    ]) {
      const f = fixture([buy, other])
      expect(f.generate().text).toBeNull()
      expect(f.generate().issues.length).toBeGreaterThan(0)
    }
    const f = fixture([buy])
    f.view.report.obligations[0].eventIds.push('event-0')
    expect(f.generate().text).toBeNull()
    f.view.report.obligations[0].eventIds.pop()
    f.view.changed = true
    expect(f.generate().text).toBeNull()
    expect(fixture([operation('BUY', '1', '35000')]).generate().text).toBeNull()
  })
  it('rejeita identificação incompleta, delimitadores injetados e URLs com credenciais', () => {
    const { data, view } = fixture([operation('BUY', '1', '40000')])
    for (const info of [
      {},
      { cb: { ...exchange.cb, name: "A'B" } },
      { cb: { ...exchange.cb, name: 'A|B' } },
      { cb: { ...exchange.cb, name: 'A\r\nB' } },
      { cb: { ...exchange.cb, url: 'https://fake:fake@example.org' } },
    ]) {
      expect(cryptoFile(data, view, 7, info as typeof exchange).text).toBeNull()
    }
  })
})
