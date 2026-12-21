import type { TaxAssessment, TaxView } from '@carteira/domain'
import { ArrowDownRight } from 'lucide-react'
import { brl, monthOf } from './tax-format'
import { D } from './ui'

const targets = {
  bills: 'Recolhimentos',
  obligations: 'Competências',
  assets: 'Bens e direitos',
  fields: 'Roteiro',
  assessments: 'Apuração',
  rows: 'Lançamentos',
}
type Target = keyof typeof targets
type Metric = { label: string; value: string; target: Target; note?: string }

function metrics({ report: r, changed }: TaxView, section: string, month: number): Metric[] {
  const matches = (m: number) => !month || m === month
  const count = (label: string, value: number, target: Target): Metric => ({
    label,
    value: String(value),
    target,
  })

  // Somente apresentação: cada parcela vem da apuração, sem refazer as regras fiscais.
  function total<T extends { issues: string[] }>(
    label: string,
    items: T[],
    read: (item: T) => string | null,
    target: Target,
  ): Metric {
    if (!items.length) return { label, value: 'Não se aplica', target }
    let sum = new D('0')
    for (const item of items) {
      const value = read(item)
      if (value === null) return { label, value: 'Pendente', target }
      sum = sum.plus(value)
    }
    const review = changed || r.issues.length > 0 || items.some((item) => item.issues.length)
    return { label, value: brl(sum.toFixed()), target, note: review ? 'Estimativa' : undefined }
  }

  const bills = r.bills.filter((b) => section === 'informe' || matches(b.month))
  function payments(): Metric {
    const paid = bills.filter((b) => b.paid !== null)
    const metric = total('Pagamentos registrados', paid, (b) => b.paid, 'bills')
    if (bills.length && !paid.length) metric.value = 'Não informado'
    else if (paid.length !== bills.length) metric.note = 'Registro parcial'
    return metric
  }
  if (section === 'darf') {
    if (!bills.length) return []
    const balance = total('Saldo a recolher', bills, (b) => b.balance, 'bills')
    if (bills.some((b) => b.paid === null) && balance.value !== 'Pendente')
      balance.note = 'Confira pagamentos'
    return [
      count('Competências', new Set(bills.map((b) => b.month)).size, 'bills'),
      total('IR após créditos', bills, (b) => b.tax, 'bills'),
      payments(),
      balance,
    ]
  }
  if (section === 'informe') {
    if (!r.positions.length && !bills.length && !r.rows.length) return []
    return [
      total('Custo de abertura', r.positions, (p) => p.openingCost, 'assets'),
      total('Custo de fechamento', r.positions, (p) => p.cost, 'assets'),
      count('Eventos no ano', new Set(r.rows.flatMap((t) => t.eventIds)).size, 'rows'),
      payments(),
    ]
  }
  if (section === 'declaracao') {
    const fields = r.declaration
    if (!fields.length) return []
    return [
      count('Fichas do roteiro', new Set(fields.map((d) => d.form)).size, 'fields'),
      count('Campos gerados', fields.length, 'fields'),
      count('Sem valor', fields.filter((d) => d.value === null).length, 'fields'),
      count('Com alertas', fields.filter((d) => d.issues.length).length, 'fields'),
    ]
  }
  if (section === 'obrigacoes') {
    const obligations = r.obligations.filter((o) => matches(o.month))
    if (!obligations.length) return []
    return [
      count('Operações registradas', new Set(obligations.flatMap((o) => o.eventIds)).size, 'rows'),
      count('Meses a informar', obligations.filter((o) => o.required === true).length, 'obligations'),
      count(
        'Meses sem obrigação da PF',
        obligations.filter((o) => o.required === false).length,
        'obligations',
      ),
      count('Meses pendentes', obligations.filter((o) => o.required === null).length, 'obligations'),
    ]
  }

  const assessments = r.assessments.filter((a) => section === 'exterior' || matches(a.month))
  const group = (key: TaxAssessment['group']) => assessments.filter((a) => a.group === key)
  const items =
    section === 'tributada'
      ? [...group('common'), ...group('dayTrade')]
      : group(
          section === 'isenta'
            ? 'exempt'
            : section === 'fii'
              ? 'fii'
              : section === 'cripto'
                ? 'crypto'
                : 'foreign',
        )
  const rows = r.rows.filter((t) => matches(monthOf(t.date)))
  if (!items.length && !(section === 'fii' && rows.some((t) => t.group === 'fii'))) return []
  const amount = (label: string, field: 'sales' | 'result' | 'withheld' | 'credit' | 'base' | 'due') =>
    total(label, items, (a) => a[field], items.length ? 'assessments' : 'rows')
  switch (section) {
    case 'tributada':
      return [
        total('Resultado comum', group('common'), (a) => a.result, 'assessments'),
        total('Resultado day trade', group('dayTrade'), (a) => a.result, 'assessments'),
        amount('IR retido', 'withheld'),
        amount('IR devido', 'due'),
      ]
    case 'isenta': {
      const exempt = rows.filter((t) => t.group === 'exempt')
      return [
        amount('Vendas elegíveis', 'sales'),
        total('Custo baixado', exempt, (t) => t.cost, 'rows'),
        total('Despesas', exempt, (t) => t.fees, 'rows'),
        amount('Ganho isento', 'result'),
      ]
    }
    case 'fii': {
      const fii = rows.filter((t) => t.group === 'fii')
      const income = fii.filter((t) =>
        ['INCOME_EXEMPT', 'INCOME_TAXED', 'DIVIDEND', 'INTEREST'].includes(t.type),
      )
      return [
        amount('Resultado de vendas', 'result'),
        total('Rendimentos brutos', income, (t) => t.gross, 'rows'),
        total(
          'Amortizações',
          fii.filter((t) => t.type === 'AMORTIZATION'),
          (t) => t.gross,
          'rows',
        ),
        amount('IR sobre vendas', 'due'),
      ]
    }
    case 'cripto':
      return [
        amount('Alienações', 'sales'),
        count('Permutas', rows.filter((t) => t.group === 'crypto' && t.type === 'SWAP').length, 'rows'),
        amount('Base tributável', 'base'),
        amount('IR devido', 'due'),
      ]
    case 'exterior':
      return [
        amount('Resultado anual', 'result'),
        amount('Imposto no exterior', 'withheld'),
        amount('Crédito utilizado', 'credit'),
        amount('IR devido no Brasil', 'due'),
      ]
    default:
      return []
  }
}

export function TaxSummary({ view, section, month }: { view: TaxView; section: string; month: number }) {
  const cards = metrics(view, section, month)
  if (!cards.length) return null
  return (
    <section className="stats" aria-label="Resumo da ficha">
      {cards.map(({ label, value, target, note }) => (
        <div key={label} className="card stat">
          <div>{label}</div>
          <strong className="sensitive">{value}</strong>
          {note && <small className="warn">{note}</small>}
          <button
            type="button"
            className="link"
            aria-label={`Ver ${targets[target]}: ${label}`}
            onClick={() => {
              const source = document.getElementById(`tax-${target}`)
              source?.focus({ preventScroll: true })
              source?.scrollIntoView({ block: 'center' })
            }}
          >
            {targets[target]} <ArrowDownRight size={14} />
          </button>
        </div>
      ))}
    </section>
  )
}
