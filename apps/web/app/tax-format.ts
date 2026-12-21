import type { TaxGroup, TaxView } from '@carteira/domain'
import type { Account, Asset } from '@carteira/domain/types'
import { money } from './ui'

export const groups: Record<TaxGroup, string> = {
  dayTrade: 'Day trade',
  common: 'Operações comuns',
  fii: 'Fundos imobiliários',
  foreign: 'Exterior',
  crypto: 'Criptoativos',
  exempt: 'Isentas',
  other: 'Outros',
}
export const months = [
  'Ano completo',
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
]
export const brl = (v: string | null) => (v === null ? 'Pendente' : money(v, 'BRL'))
export const day = (s: string) => s.slice(0, 10).split('-').reverse().join('/')
export const monthOf = (date: string) => parseInt(date.slice(5, 7), 10)
export function download(name: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function fiscalCsv(
  { report: r, settings: s, revision, changed }: TaxView,
  assets: Asset[],
  accounts: Account[],
) {
  const name = (id: string) => assets.find((a) => a.id === id)?.ticker ?? id
  const place = (id: string) => {
    const a = accounts.find((i) => i.id === id)
    return [a?.broker, a?.name, s.accounts.find((i) => i.accountId === id)?.country ?? 'País pendente']
  }
  const rows: (string | number | null | undefined)[][] = [
    [
      'Vértice • Conferência auxiliar em BRL',
      r.year,
      r.version,
      changed ? 'Recalcular' : revision ? `Versão ${revision}` : 'Prévia',
    ],
    ['Pendências', ...r.issues],
    [],
    [
      'Ativo',
      'Instituição',
      'Conta',
      'País',
      'Qtd. inicial',
      'Custo inicial',
      'Qtd. final',
      'Custo final',
      'Revisar',
    ],
    ...r.positions.map((p) => [
      name(p.assetId),
      ...place(p.accountId),
      p.openingQuantity,
      p.openingCost,
      p.quantity,
      p.cost,
      p.issues.join('; '),
    ]),
    [],
    [
      'Competência',
      'Modalidade',
      'Vendas',
      'Resultado',
      'Compensação',
      'Prejuízo a transportar',
      'Base',
      'Imposto',
      'Retido',
      'Crédito',
      'Devido',
      'Código',
      'Vencimento',
      'Regra',
      'Revisar',
    ],
    ...r.assessments.map((a) => [
      a.group === 'foreign' ? 'Anual' : months[a.month],
      groups[a.group],
      a.sales,
      a.result,
      a.offset,
      a.loss,
      a.base,
      a.tax,
      a.withheld,
      a.credit,
      a.due,
      a.code ?? 'Não se aplica',
      a.deadline ?? 'Não se aplica',
      a.rule,
      a.issues.join('; '),
    ]),
    [],
    ['Mês', 'Receita', 'Vencimento', 'Tributo', 'Transportado', 'Diferido', 'Pago', 'Saldo', 'Revisar'],
    ...r.bills.map((b) => [
      months[b.month],
      b.code,
      b.deadline,
      b.tax,
      b.carried,
      b.deferred,
      b.paid ?? 'Não informado',
      b.balance,
      b.issues.join('; '),
    ]),
    [],
    ['Mês', 'Norma', 'Responsável', 'Volume', 'Limite', 'Obrigação PF', 'Prazo', 'Revisar', 'Eventos'],
    ...r.obligations.map((o) => [
      months[o.month],
      o.regime,
      o.responsible,
      o.volume,
      o.limit,
      o.required === null ? 'Pendente' : o.required ? 'Sim' : 'Não',
      o.deadline,
      o.issues.join('; '),
      o.eventIds.join(' '),
    ]),
    [],
    [
      'Data',
      'Ativo',
      'Instituição',
      'Conta',
      'País',
      'Grupo',
      'Tipo',
      'Quantidade',
      'Moeda',
      'Original',
      'Câmbio',
      'Fonte',
      'Bruto',
      'Custo',
      'Despesas',
      'Resultado',
      'Regra',
      'Revisar',
      'Eventos',
    ],
    ...r.rows.map((t) => [
      t.date,
      name(t.assetId),
      ...place(t.accountId),
      groups[t.group],
      t.type,
      t.quantity,
      t.currency,
      t.original,
      t.fx,
      t.source,
      t.gross,
      t.cost,
      t.fees,
      t.result,
      t.rule,
      t.issues.join('; '),
      t.eventIds.join(' '),
    ]),
    [],
    ['Ficha', 'Grupo / código', 'Campo', 'Discriminação', 'Valor', 'Revisar'],
    ...r.declaration.map((d) => [d.form, d.code, d.field, d.description, d.value, d.issues.join('; ')]),
  ]
  return (
    '\uFEFF' +
    rows
      .map((row) =>
        row
          .map((value) => {
            const raw = String(value ?? 'Pendente')
            const safe = /^-?\d+(\.\d+)?$/.test(raw)
              ? raw.replace('.', ',')
              : /^\s*[=+@-]/.test(raw)
                ? `'${raw}`
                : raw
            return `"${safe.replaceAll('"', '""')}"`
          })
          .join(';'),
      )
      .join('\r\n')
  )
}
