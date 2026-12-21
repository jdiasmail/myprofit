import { describe, expect, it } from 'vitest'
import { type EventInput, report, type TaxSettings, taxReport } from '../src/index.ts'
import { ledger, operation } from './fixtures.ts'

function settings(extra: Partial<TaxSettings> = {}): TaxSettings {
  return {
    resident: true,
    complete: true,
    accounts: ['cb', 'bin', 'by'].map((accountId) => ({ accountId, country: 'BR', custody: 'BR' })),
    assets: [{ assetId: 'fund', kind: 'STOCK' }],
    losses: { common: '0', dayTrade: '0', fii: '0', foreign: '0' },
    openings: [],
    months: [],
    events: [],
    ...extra,
  }
}
const trade = (
  type: EventInput['type'],
  day: string,
  quantity: string,
  gross?: string,
  extra: Partial<EventInput> = {},
) =>
  operation(type, quantity, undefined, {
    assetId: 'fund',
    at: `${day}T15:00:00Z`,
    currency: 'BRL',
    gross,
    ...extra,
  })
const crypto = (...args: Parameters<typeof trade>) => ({ ...trade(...args), assetId: 'btc' })

describe('IR-BR · apuração independente do razão gerencial', () => {
  it('reproduz os dois exemplos oficiais da RFB, com despesas e retenção documentada', () => {
    const data = ledger([
      trade('BUY', '2024-01-10', '100', '2000', { fee: '1.25' }),
      trade('SELL', '2024-01-26', '100', '3000', { fee: '2' }),
      trade('BUY', '2024-02-10', '1000', '50000', { fee: '15' }),
      trade('SELL', '2024-02-26', '1000', '60000', { fee: '18' }),
    ])
    const input = settings({ months: [{ month: 2, commonIR: '3' }] })
    const state = structuredClone(data)
    const original = report(data, 'BRL')
    const ir = taxReport(data, 2024, input)
    expect(ir.assessments[0]).toMatchObject({ group: 'exempt', result: '996.75', tax: '0' })
    expect(ir.assessments[1]).toMatchObject({
      result: '9967',
      tax: '1495.05',
      credit: '3',
      due: '1492.05',
    })
    expect(ir.bills[0]).toMatchObject({ code: '6015', balance: '1492.05', deadline: '2024-03-28' })
    expect(taxReport(data, 2024, input)).toEqual(ir)
    expect(data).toEqual(state)
    expect(report(data, 'BRL')).toEqual(original)
  })
  it.each([
    ['19999.99', 'exempt'],
    ['20000', 'exempt'],
    ['20000.01', 'common'],
  ])('compara o total mensal consolidado de ações: %s', (gross, group) => {
    const data = ledger([
      trade('BUY', '2025-01-01', '1', '1000'),
      trade('SELL', '2025-01-02', '1', gross),
    ])
    expect(taxReport(data, 2025, settings()).assessments[0].group).toBe(group)
  })
  it('consolida custo no CPF e preserva as contas e transferências próprias', () => {
    const data = ledger([
      trade('BUY', '2025-01-03', '2', '200'),
      trade('BUY', '2025-01-04', '2', '600', { accountId: 'bin' }),
      trade('TRANSFER', '2025-01-05', '1', undefined, { toAccountId: 'by' }),
      trade('SELL', '2025-01-10', '1', '18000', { accountId: 'by' }),
      trade('SELL', '2025-01-14', '1', '3000'),
    ])
    const ir = taxReport(data, 2025, settings({ months: [{ month: 1, commonIR: '0' }] }))
    expect(ir.assessments[0]).toMatchObject({
      group: 'common',
      sales: '21000',
      result: '20600',
      due: '3090',
    })
    expect(ir.positions).toMatchObject([{ accountId: 'bin', quantity: '2', cost: '400' }])
  })
  it.each(['ETF', 'BDR'] as const)(
    '%s não herda a isenção de ações; apura DT FIFO parcial inclusive vendido antes da compra',
    (kind) => {
      const data = ledger([
        trade('BUY', '2025-01-02', '5', '100'),
        trade('SELL', '2025-01-03', '3', '120', { fee: '3' }),
        trade('BUY', '2025-01-03', '1', '10', { fee: '1' }),
        trade('BUY', '2025-01-03', '1', '20'),
      ])
      const ir = taxReport(
        data,
        2025,
        settings({
          assets: [{ assetId: 'fund', kind }],
          months: [{ month: 1, commonIR: '0', dayIR: '1' }],
        }),
      )
      expect(ir.rows.filter((r) => r.type === 'DAY_TRADE').map((r) => r.result)).toEqual(['28', '19'])
      expect(ir.assessments).toMatchObject([
        { group: 'common', result: '19', tax: '2.85' },
        { group: 'dayTrade', result: '47', tax: '9.4', credit: '1' },
      ])
      expect(ir.bills[0].balance).toBe('11.25')
      expect(ir.positions[0]).toMatchObject({ quantity: '4', cost: '80' })
    },
  )
  it('não casa day trade entre intermediárias distintas; transporta perdas e IRRF na modalidade', () => {
    const data = ledger([
      trade('BUY', '2025-01-02', '2', '200'),
      trade('SELL', '2025-01-03', '1', '50'),
      trade('BUY', '2025-01-03', '1', '100', { accountId: 'bin' }),
      trade('SELL', '2025-02-03', '1', '350'),
    ])
    const ir = taxReport(
      data,
      2025,
      settings({
        assets: [{ assetId: 'fund', kind: 'BDR' }],
        months: [
          { month: 1, commonIR: '1' },
          { month: 2, commonIR: '2', paid6015: '10' },
        ],
      }),
    )
    expect(ir.assessments).toMatchObject([
      { group: 'common', loss: '50', due: '0' },
      { group: 'common', offset: '50', base: '200', credit: '3', due: '27' },
    ])
    expect(ir.bills[1].balance).toBe('17')
  })
  it('diferimento inferior a R$10 por código e retenção desconhecida não é zero', () => {
    const data = ledger([
      trade('BUY', '2025-01-02', '2', '200'),
      trade('SELL', '2025-01-03', '1', '140'),
      trade('SELL', '2025-02-03', '1', '140'),
    ])
    const input = settings({
      assets: [{ assetId: 'fund', kind: 'ETF' }],
      months: [
        { month: 1, commonIR: '0' },
        { month: 2, commonIR: '0' },
      ],
    })
    expect(taxReport(data, 2025, input).bills).toMatchObject([
      { tax: '6', balance: '0' },
      { carried: '6', balance: '12' },
    ])
    expect(taxReport(data, 2025, { ...input, months: [] }).assessments[0]).toMatchObject({
      withheld: null,
      due: null,
      tax: '6',
    })
  })
  it('FII separa amortização e rendimentos da alienação sem aplicar a isenção de ações', () => {
    const data = ledger([
      trade('BUY', '2025-02-02', '2', '400'),
      trade('DIVIDEND', '2025-02-12', '1', '20'),
      trade('DIVIDEND', '2025-02-13', '1', '5'),
      trade('SELL', '2025-02-14', '1', '290'),
    ])
    const ir = taxReport(
      data,
      2025,
      settings({
        assets: [{ assetId: 'fund', kind: 'FII' }],
        months: [{ month: 2, fiiIR: '1' }],
        events: [
          { eventId: 'event-1', nature: 'AMORTIZATION' },
          { eventId: 'event-2', nature: 'EXEMPT' },
        ],
      }),
    )
    expect(ir.assessments).toMatchObject([{ group: 'fii', result: '100', tax: '20', due: '19' }])
    expect(ir.positions[0].cost).toBe('190')
    expect(ir.declaration.find((f) => f.form === 'Rendimentos isentos')?.value).toBe('5')
  })
  it('recalcula após correção, estorno, duplicidade e substituição explícita do saldo inicial sem gerar compras', () => {
    const data = ledger([
      trade('BUY', '2024-12-30', '2', '300'),
      trade('SELL', '2025-04-12', '1', '30000'),
    ])
    const corrected = structuredClone(data)
    corrected.events[0].gross = '200'
    expect(taxReport(data, 2025, settings()).rows[0].result).toBe('29850')
    expect(taxReport(corrected, 2025, settings()).rows[0].result).toBe('29900')
    corrected.events.shift()
    expect(taxReport(corrected, 2025, settings()).rows[0].result).toBeNull()
    const opening = settings({
      openings: [{ accountId: 'cb', assetId: 'fund', quantity: '2', cost: '400' }],
    })
    const ir = taxReport(data, 2025, opening)
    expect(ir.rows).toHaveLength(1)
    expect(ir.rows[0].result).toBe('29800')
    expect(ir.positions[0]).toMatchObject({
      openingCost: '400',
      openingQuantity: '2',
      quantity: '1',
      cost: '200',
    })
    data.events.push(data.events[1])
    expect(taxReport(data, 2025, opening).rows).toHaveLength(1)
    expect(taxReport(data, 2025, opening).issues.join()).toMatch(/duplicado/)
  })
  it('corte fiscal no horário de Brasília e sem cobertura não há saldo final', () => {
    const data = ledger([
      trade('BUY', '2025-01-01', '1', '300', { at: '2025-01-01T02:59:00Z' }),
      trade('SELL', '2026-01-01', '1', '40000', { at: '2026-01-01T02:59:00Z' }),
    ])
    const ir = taxReport(
      data,
      2025,
      settings({ complete: false, months: [{ month: 12, commonIR: '0' }] }),
    )
    expect(ir.assessments[0]).toMatchObject({ month: 12, result: '39700', due: null })
    expect(ir.positions[0].openingQuantity).toBe('1')
    for (const year of [2023, 2027])
      expect(taxReport(data, year, settings()).assessments).toHaveLength(0)
  })
})

describe('Cripto e exterior', () => {
  it.each([
    ['34999.99', '0'],
    ['35000', '0'],
    ['35000.01', '4500'],
  ])('alienações domésticas e novo código: %s', (gross, tax) => {
    const data = ledger([
      crypto('BUY', '2026-01-01', '1', '5000'),
      crypto('SELL', '2026-05-10', '1', gross),
    ])
    const ir = taxReport(data, 2026, settings())
    expect(ir.assessments[0]).toMatchObject({ group: 'crypto', tax, code: '1897' })
    expect(ir.obligations[1]).toMatchObject({ volume: '0', required: false })
  })
  it('considera valor justo de permutas, baixa da taxa em terceiro ativo e não presume paridade', () => {
    const data = ledger([
      crypto('BUY', '2026-01-01', '2', '20000'),
      trade('BUY', '2026-01-02', '5', '10', { assetId: 'bnb' }),
      crypto('SWAP', '2026-04-01', '1', '30000', {
        toAssetId: 'usdc',
        toQuantity: '5000',
        feeAssetId: 'bnb',
        fee: '1',
        feePrice: '4',
      }),
      crypto('SWAP', '2026-04-02', '1', '20000', { toAssetId: 'eth', toQuantity: '2' }),
    ])
    for (const id of ['usdc', 'eth'])
      data.assets.push({
        id,
        name: id,
        ticker: id,
        kind: id === 'usdc' ? 'Stablecoin' : 'Criptomoeda',
        market: 'Global',
        currency: 'USD',
      })
    const ir = taxReport(data, 2026, settings())
    expect(ir.assessments[0]).toMatchObject({
      sales: '50004',
      result: '29998',
      tax: '4499.7',
      code: '4600',
    })
    expect(ir.positions.find((p) => p.assetId === 'usdc')).toMatchObject({
      cost: '30000',
      quantity: '5000',
    })
    expect(ir.positions.find((p) => p.assetId === 'eth')).toMatchObject({ cost: '20000', quantity: '2' })
    data.events[2].gross = undefined
    expect(taxReport(data, 2026, settings()).assessments[0].tax).toBeNull()
  })
  it.each([
    ['06', '29999.99', false],
    ['06', '30000', false],
    ['06', '30000.01', true],
    ['07', '34999.99', false],
    ['07', '35000', false],
    ['07', '35000.01', true],
  ] as const)('obrigação mensal: %s/26, %s', (month, gross, required) => {
    const data = ledger([crypto('BUY', `2026-${month}-01`, '1', gross)])
    const ir = taxReport(
      data,
      2026,
      settings({ accounts: [{ accountId: 'cb', custody: 'SELF', country: 'BR' }] }),
    )
    expect(ir.obligations).toHaveLength(1)
    expect(ir.obligations[0].required).toBe(required)
    expect(ir.obligations[0].regime).toContain(month === '06' ? '1.888' : 'DeCripto')
  })
  it('transferência entre regimes conserva o custo; venda no exterior entra só na DAA', () => {
    const data = ledger([
      crypto('BUY', '2026-01-01', '1', '20000'),
      crypto('TRANSFER', '2026-06-05', '1', '25000', { toAccountId: 'bin' }),
      crypto('SELL', '2026-07-05', '1', '30000', { accountId: 'bin' }),
    ])
    const ir = taxReport(
      data,
      2026,
      settings({
        accounts: [
          { accountId: 'cb', custody: 'BR', country: 'BR' },
          { accountId: 'bin', custody: 'FOREIGN', country: 'US' },
        ],
        events: [{ eventId: 'event-2', foreignTax: '0' }],
      }),
    )
    expect(ir.assessments).toMatchObject([
      { group: 'foreign', result: '10000', due: '1500', code: null },
    ])
    expect(ir.obligations[1].volume).toBe('25000')
    expect(ir.bills).toHaveLength(0)
  })
  it('IBIT e SLV: converte o principal historicamente e limita crédito por rendimento; sem BTC indireto', () => {
    const data = ledger([
      trade('BUY', '2025-01-04', '2', '200', { assetId: 'ibit', currency: 'USD', fx: '99' }),
      trade('SELL', '2025-10-04', '1', '100', { assetId: 'ibit', currency: 'USD' }),
      trade('DIVIDEND', '2025-12-01', '1', '10', { assetId: 'slv', currency: 'USD' }),
    ])
    data.assets.push({
      id: 'slv',
      name: 'SLV',
      ticker: 'SLV',
      kind: 'ETF',
      market: 'US',
      currency: 'USD',
    })
    data.holdings.push({
      fundId: 'ibit',
      underlyingId: 'btc',
      at: '2024-01-01T00:00:00Z',
      mode: 'UNITS',
      value: '0.001',
      source: 'test',
    })
    const input = settings({
      assets: [
        { assetId: 'slv', kind: 'FOREIGN' },
        { assetId: 'ibit', kind: 'FOREIGN' },
      ],
      events: [
        { eventId: 'event-0', fx: '5' },
        { eventId: 'event-1', fx: '6', foreignTax: '0' },
        { eventId: 'event-2', fx: '6', foreignTax: '18', creditAllowed: true },
      ],
    })
    const ir = taxReport(data, 2025, input)
    expect(ir.assessments).toMatchObject([
      { group: 'foreign', result: '160', tax: '24', withheld: '18', credit: '9', due: '15' },
    ])
    expect(ir.positions).toMatchObject([{ assetId: 'ibit', cost: '500' }])
    input.events.shift()
    expect(taxReport(data, 2025, input).assessments[0].tax).toBeNull()
  })
})

describe('Pendências, documentos e transporte entre períodos', () => {
  it('mantém abertura desconhecida distinta de zero e não declara custo inicial inventado', () => {
    const data = ledger([trade('BUY', '2025-06-01', '2', '200')])
    const report = taxReport(data, 2025, settings({ complete: false }))
    expect(report.positions[0]).toMatchObject({
      openingQuantity: null,
      openingCost: null,
      quantity: '2',
    })
    expect(report.declaration[0].value).toBeNull()
    expect(taxReport(data, 2025, settings()).positions[0].openingCost).toBe('0')
  })
  it('aplica o limite de pequeno valor ao conjunto, mas não tributa duas vezes o lucro da exchange estrangeira', () => {
    const data = ledger([
      crypto('BUY', '2025-01-03', '1', '10000'),
      crypto('BUY', '2025-01-03', '1', '12000', { accountId: 'bin' }),
      crypto('SELL', '2025-01-10', '1', '20000'),
      crypto('SELL', '2025-01-10', '1', '16000', { accountId: 'bin' }),
    ])
    const ir = taxReport(
      data,
      2025,
      settings({
        accounts: [
          { accountId: 'cb', country: 'BR', custody: 'SELF' },
          { accountId: 'bin', country: 'US', custody: 'FOREIGN' },
        ],
        events: [{ eventId: 'event-3', foreignTax: '0' }],
      }),
    )
    expect(ir.assessments).toMatchObject([
      { group: 'crypto', sales: '20000', due: '1500' },
      { group: 'foreign', sales: '16000', due: '600' },
    ])
    expect(ir.bills).toHaveLength(1)
    expect(ir.bills[0].balance).toBe('1500')
  })
  it('não deduz perda da permuta de outro ganho isento no roteiro', () => {
    const data = ledger([
      crypto('BUY', '2025-01-04', '2', '20000'),
      crypto('SELL', '2025-02-01', '1', '9000'),
      crypto('SELL', '2025-02-02', '1', '15000'),
    ])
    expect(taxReport(data, 2025, settings()).declaration).toContainEqual(
      expect.objectContaining({ form: 'Rendimentos isentos', code: '05', value: '5000' }),
    )
  })
  it('mantém retenção da distribuição do FII fora do DARF e exige comprovação', () => {
    const data = ledger([trade('DIVIDEND', '2025-03-01', '1', '200')])
    const input = settings({
      assets: [{ assetId: 'fund', kind: 'FII' }],
      events: [{ eventId: 'event-0', nature: 'TAXABLE' }],
    })
    const draft = taxReport(data, 2025, input)
    expect(draft.rows[0].issues.join()).toMatch(/IRRF/)
    input.events[0].incomeIR = '40'
    const checked = taxReport(data, 2025, input)
    expect(checked.declaration).toContainEqual(
      expect.objectContaining({ field: 'IRRF sobre distribuição', value: '40', issues: [] }),
    )
    expect(checked.bills).toHaveLength(0)
  })
  it.each([
    ['3.99', '0', '9.99'],
    ['4', '10', '0'],
    ['4.01', '10.01', '0'],
  ])(
    'soma principal diferido de janeiro (%s) apenas no mesmo código',
    (previous6015, balance, deferred) => {
      const data = ledger([
        trade('BUY', '2026-01-02', '1', '100'),
        trade('SELL', '2026-01-12', '1', '140'),
      ])
      const report = taxReport(
        data,
        2026,
        settings({
          assets: [{ assetId: 'fund', kind: 'ETF' }],
          months: [{ month: 1, commonIR: '0' }],
          deferred: { previous6015, previous4600: '6' },
        }),
      )
      expect(report.bills[0]).toMatchObject({ tax: '6', carried: previous6015, balance, deferred })
    },
  )
  it('não usa imposto de uma aplicação para abater imposto de outra após perdas', () => {
    const data = ledger([
      trade('BUY', '2025-01-04', '1', '1000'),
      trade('SELL', '2025-01-07', '1', '800'),
      trade('DIVIDEND', '2025-01-08', '1', '300'),
      trade('INTEREST', '2025-01-10', '1', '1000', { assetId: 'ibit' }),
    ])
    const ir = taxReport(
      data,
      2025,
      settings({
        assets: [
          { assetId: 'fund', kind: 'FOREIGN' },
          { assetId: 'ibit', kind: 'FOREIGN' },
        ],
        events: [
          { eventId: 'event-2', foreignTax: '45', creditAllowed: true },
          { eventId: 'event-3', foreignTax: '0' },
        ],
      }),
    )
    expect(ir.assessments[0]).toMatchObject({ result: '1100', tax: '165', credit: '15', due: '150' })
  })
})
