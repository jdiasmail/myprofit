import { demo } from '@carteira/domain'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Change, Dashboard } from '../app/dashboard'
import { Market, Transactions } from '../app/pages'
import { format, money, PortfolioContext } from '../app/ui'

function render(view: ReactNode) {
  const state = demo()
  const context = {
    state,
    demo: true,
    open: vi.fn(),
    go: vi.fn(),
    save: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
  }
  return renderToStaticMarkup(
    <PortfolioContext.Provider value={context}>{view}</PortfolioContext.Provider>,
  )
}

describe('Apresentação da referência', () => {
  it('mantém precisão decimal e distingue valor ausente de saldo zero', () => {
    expect(money(null)).toBe('—')
    expect(money('0')).toBe('US$ 0,00')
    expect(money('-27340.40')).toBe('−US$ 27.340,40')
    expect(format('123456789123456789.00123456')).toBe('123.456.789.123.456.789,00123456')
  })
  it('mostra uma carteira diversificada e identifica os valores fictícios', () => {
    const html = render(<Dashboard />)
    for (const text of [
      'DEMO-AC1',
      'ETF simulado de Ibovespa',
      'DEMO-FII',
      '1.274,60',
      'preços e câmbio fictícios',
      'Distribuição',
    ])
      expect(html).toContain(text)
    expect(html).not.toMatch(/IBIT|BTC|Conciliação necessária/)
  })
  it('marca operações e cotações como simuladas sem exibir datas técnicas', () => {
    const operations = render(<Transactions id="demo-ac1" />)
    const market = render(<Market />)
    expect(operations).toContain('Operações fictícias')
    expect(operations).toContain('DEMO-AC1')
    expect(market).toContain('Cotações simuladas')
    expect(market).toContain('Demonstração fictícia')
    expect(operations + market).not.toContain('2000')
  })
})

describe('Variações da carteira', () => {
  it.each([
    ['0.25', '+25,00%', 'positive'],
    ['-0.015', '−1,50%', 'negative'],
    ['0', '0,00%', 'change'],
    [null, '—', 'muted'],
    ['-0.000001', '−0,0001%', 'negative'],
  ])('apresenta sinal, direção e precisão de %s', (ratio, text, tone) => {
    const html = renderToStaticMarkup(<Change ratio={ratio} />)
    expect(html).toContain(text)
    expect(html).toContain(tone)
  })
})
