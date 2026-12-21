import type { TaxAssessment, TaxGroup, TaxRow, TaxView } from '@carteira/domain'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Check, Clipboard, Download, History, Printer, Settings2 } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { CryptoExport } from './tax-crypto'
import { TaxEditor } from './tax-editor'
import { brl, day, download, fiscalCsv, groups, monthOf, months } from './tax-format'
import { taxPages } from './tax-menu'
import { priorDraft } from './tax-suggestions'
import { TaxSummary } from './tax-summary'
import { Empty, Facts, format, labels, request, usePortfolio } from './ui'

const types: Record<string, string> = {
  ...labels,
  DAY_TRADE: 'Day trade',
  FEE_SALE: 'Taxa em ativo',
  AMORTIZATION: 'Amortização',
  INCOME_EXEMPT: 'Rendimento isento',
  INCOME_TAXED: 'Rendimento tributado',
}
const sources = {
  bolsa:
    'https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/pagamento/renda-variavel',
  exterior: 'https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2023/lei/l14754.htm',
  cripto:
    'https://www.gov.br/receitafederal/pt-br/assuntos/orientacao-tributaria/declaracoes-e-demonstrativos/criptoativos',
  irpf: 'https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda',
  darf: 'https://sicalc.receita.fazenda.gov.br/sicalc/principal',
}
function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="link" href={href} target="_blank" rel="noreferrer">
      {children}
      <ArrowUpRight size={15} />
    </a>
  )
}
function Issues({ items }: { items: string[] }) {
  return items.length ? (
    <ul className="taxIssues warn">
      {[...new Set(items)].map((i) => (
        <li key={i}>{i}</li>
      ))}
    </ul>
  ) : null
}
function Copy({ text, label = 'Copiar' }: { text: string; label?: string }) {
  const [message, setMessage] = useState('')
  return (
    <button
      type="button"
      className="link"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setMessage('Copiado')
        } catch {
          setMessage('Selecione o texto e copie manualmente')
        }
        setTimeout(() => setMessage(''), 3000)
      }}
    >
      {message === 'Copiado' ? <Check size={15} /> : <Clipboard size={15} />}
      {message || label}
    </button>
  )
}
function EventRows({ rows }: { rows: TaxRow[] }) {
  const { asset, account, events } = usePortfolio()
  const [limit, setLimit] = useState(40)
  const [printing, setPrinting] = useState(false)
  useEffect(() => {
    const before = () => setPrinting(true)
    const after = () => setPrinting(false)
    window.addEventListener('beforeprint', before)
    window.addEventListener('afterprint', after)
    return () => {
      window.removeEventListener('beforeprint', before)
      window.removeEventListener('afterprint', after)
    }
  }, [])
  return (
    <div className="taxEvents">
      {rows.slice(0, printing ? rows.length : limit).map((t) => {
        const place = account(t.accountId)
        const id = t.eventIds.join('-') + t.type + t.assetId
        const show = (n: string | null) => (n === null ? '—' : brl(n))
        return (
          <details key={id} className="taxItem">
            <summary>
              <span>
                {day(t.date)} · {asset(t.assetId)?.ticker} · {types[t.type] ?? t.type}
                <small>
                  {place?.broker} · {place?.name} · {groups[t.group]}
                </small>
              </span>
              <span className="sensitive">
                {t.result !== null ? brl(t.result) : show(t.gross)}
                <small className={t.issues.length ? 'warn' : ''}>
                  {t.issues.length ? 'Revisar' : t.result !== null ? 'Resultado' : 'Bruto'}
                </small>
              </span>
            </summary>
            <div className="taxDetail">
              <p>{t.rule}</p>
              <Facts
                rows={[
                  ['Quantidade / fator', format(t.quantity, 24)],
                  ['Original', t.original === null ? '—' : `${t.currency} ${format(t.original, 24)}`],
                  ['Referência', t.source],
                  ['Câmbio (R$/USD)', format(t.fx, 16)],
                  ['Bruto', show(t.gross)],
                  ['Custo', show(t.cost)],
                  ['Despesas', show(t.fees)],
                  ['Resultado', show(t.result)],
                ]}
              />
              <Issues items={t.issues} />
              {t.eventIds.map((id) => {
                const e = events.find((e) => e.id === id)
                return (
                  <p className="hint sensitive" key={id}>
                    {e
                      ? `${labels[e.type]} · ${account(e.accountId)?.name} · ${format(e.quantity, 24)} ${asset(e.assetId)?.ticker}${e.toAssetId ? ` → ${format(e.toQuantity, 24)} ${asset(e.toAssetId)?.ticker}` : ''}`
                      : 'Referência histórica'}{' '}
                    · {id}
                  </p>
                )
              })}
            </div>
          </details>
        )
      })}
      {rows.length > limit && (
        <button type="button" className="link" onClick={() => setLimit(limit + 80)}>
          Mostrar mais ({rows.length - limit})
        </button>
      )}
    </div>
  )
}
function Assessments({ items, rows }: { items: TaxAssessment[]; rows: TaxRow[] }) {
  return (
    <>
      {items.map((a) => (
        <details key={a.group + a.month} className="taxItem">
          <summary>
            <span>
              {groups[a.group]}
              <small>
                {a.group === 'foreign' ? 'Ano completo' : months[a.month]} ·{' '}
                {a.code ? `Receita ${a.code}` : 'Sem DARF mensal'}
              </small>
            </span>
            <span className="sensitive">
              {brl(a.due)}
              <small>{a.issues.length ? 'Conferir apuração' : 'Devido'}</small>
            </span>
          </summary>
          <div className="taxDetail">
            <p>{a.rule}</p>
            <Facts
              rows={[
                ['Vendas', brl(a.sales)],
                ['Resultado', brl(a.result)],
                [
                  'Prejuízo compensado',
                  a.group === 'crypto' || a.group === 'exempt' ? 'Não se aplica' : brl(a.offset),
                ],
                [
                  'Prejuízo a transportar',
                  a.group === 'crypto' || a.group === 'exempt' ? 'Não se aplica' : brl(a.loss),
                ],
                ['Base tributável', brl(a.base)],
                ['Imposto calculado', brl(a.tax)],
                [
                  'Retenção / imposto no exterior',
                  a.group === 'crypto' || a.group === 'exempt' ? 'Não se aplica' : brl(a.withheld),
                ],
                [
                  'Crédito',
                  a.group === 'crypto' || a.group === 'exempt' ? 'Não se aplica' : brl(a.credit),
                ],
                ['Tributo devido', brl(a.due)],
              ]}
            />
            <Issues items={a.issues} />
            <EventRows
              rows={rows.filter(
                (t) => t.group === a.group && (t.group === 'foreign' || monthOf(t.date) === a.month),
              )}
            />
          </div>
        </details>
      ))}
    </>
  )
}
function Annual({ view }: { view: TaxView }) {
  const { asset, account } = usePortfolio()
  const { report: r, settings: s } = view
  return (
    <>
      <section id="tax-assets" tabIndex={-1} className="card tableCard">
        <div className="heading">
          <h2>Bens e direitos</h2>
          <small>Custo fiscal · não é valor de mercado</small>
        </div>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Ativo · instituição · país</th>
                <th>Qtd. inicial</th>
                <th>Custo {r.year - 1}</th>
                <th>Qtd. final</th>
                <th>Custo {r.year}</th>
              </tr>
            </thead>
            <tbody>
              {r.positions.map((p) => {
                const a = account(p.accountId)
                return (
                  <tr key={p.assetId + p.accountId}>
                    <td>
                      <strong>{asset(p.assetId)?.ticker}</strong>
                      <small>
                        {a?.broker} · {a?.name} ·{' '}
                        {s.accounts.find((i) => i.accountId === p.accountId)?.country ?? 'País pendente'}
                      </small>
                      <Issues items={p.issues} />
                    </td>
                    <td data-label="Qtd. inicial" className="sensitive">
                      {p.openingQuantity === null ? 'Pendente' : format(p.openingQuantity, 24)}
                    </td>
                    <td data-label="Custo inicial" className="sensitive">
                      {brl(p.openingCost)}
                    </td>
                    <td data-label="Qtd. final" className="sensitive">
                      {format(p.quantity, 24)}
                    </td>
                    <td data-label="Custo final" className="sensitive">
                      {brl(p.cost)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {!r.positions.length && <Empty>Nenhum saldo no início ou no fim do período registrado.</Empty>}
      </section>
      <section className="card">
        <h2>Rendimentos e amortizações</h2>
        <EventRows
          rows={r.rows.filter((t) =>
            [
              'DIVIDEND',
              'INTEREST',
              'AMORTIZATION',
              'INCOME_TAXED',
              'INCOME_EXEMPT',
              'STAKING_REWARD',
              'AIRDROP',
            ].includes(t.type),
          )}
        />
        {!r.rows.some((t) =>
          [
            'DIVIDEND',
            'INTEREST',
            'AMORTIZATION',
            'INCOME_TAXED',
            'INCOME_EXEMPT',
            'STAKING_REWARD',
            'AIRDROP',
          ].includes(t.type),
        ) && (
          <p className="hint">Sem rendimentos identificados. Confira os informes das instituições.</p>
        )}
      </section>
    </>
  )
}
function Worksheet({
  view,
  section,
  month,
  historical,
}: {
  view: TaxView
  section: string
  month: number
  historical: boolean
}) {
  const { report: r } = view
  const annual = ['informe', 'declaracao', 'exterior'].includes(section)
  const match = (m: number) => annual || !month || month === m
  const filter: Record<string, TaxGroup[]> = {
    tributada: ['common', 'dayTrade'],
    isenta: ['exempt'],
    fii: ['fii'],
    cripto: ['crypto'],
    exterior: ['foreign'],
  }
  const include = (group: TaxGroup) => !filter[section] || filter[section].includes(group)
  const obligations = r.obligations.filter((o) => match(o.month))
  const ids = new Set(obligations.flatMap((o) => o.eventIds))
  const rows = r.rows.filter(
    (t) =>
      match(monthOf(t.date)) &&
      include(t.group) &&
      (section !== 'obrigacoes' || t.eventIds.some((id) => ids.has(id))),
  )
  const list = r.assessments.filter((a) => match(a.month) && include(a.group))
  const bills = r.bills.filter((b) => match(b.month))
  return (
    <>
      {section === 'informe' && <Annual view={view} />}
      {section === 'declaracao' && (
        <section id="tax-fields" tabIndex={-1} className="card">
          <div className="heading">
            <h2>Roteiro · exercício {r.year + 1}</h2>
            <External href={sources.irpf}>Meu Imposto de Renda</External>
          </div>
          <p className="hint">
            Abra a declaração do exercício, confira os informes e a pré-preenchida e preencha cada ficha
            apenas uma vez. Revise dados pessoais, dependentes, rendas fora da carteira, despesas
            dedutíveis e dívidas no programa oficial. Não há transmissão pelo Vértice.
          </p>
          {r.declaration.map((d, i) => (
            <div className="taxField" key={[d.form, d.field, d.description, i].join(':')}>
              <strong>
                {d.form} · {d.code}
              </strong>
              <p>{d.field}</p>
              <p className="sensitive">{d.description}</p>
              <div className="row">
                <b className="sensitive">{brl(d.value)}</b>
                <div className="actions">
                  <Copy text={d.description} />
                  {d.value !== null && <Copy text={d.value.replace('.', ',')} label="Copiar valor" />}
                </div>
              </div>
              <Issues items={d.issues} />
            </div>
          ))}
          {!r.declaration.length && (
            <Empty>
              Nenhuma ficha preenchível com os registros atuais. Revise as classificações e os saldos de
              abertura.
            </Empty>
          )}
        </section>
      )}
      {['darf', 'informe'].includes(section) && (
        <section id="tax-bills" tabIndex={-1} className="card">
          <div className="heading">
            <h2>Recolhimentos por competência</h2>
            <External href={sources.darf}>Abrir Sicalc</External>
          </div>
          <p className="hint">
            Memória de cálculo, não uma guia. Confira a liquidação e o vencimento no Sicalc. Para
            atrasos, calcule juros e multa no serviço oficial.
          </p>
          {bills.map((b) => (
            <details className="taxItem" key={b.code + b.month}>
              <summary>
                <span>
                  {months[b.month]} · {b.code}
                  <small>Vencimento de referência: {day(b.deadline)}</small>
                </span>
                <span className="sensitive">
                  {brl(b.balance)}
                  <small>{b.issues.length ? 'Conferir' : 'Saldo a recolher'}</small>
                </span>
              </summary>
              <div className="taxDetail">
                <Facts
                  rows={[
                    ['Tributo após créditos', brl(b.tax)],
                    ['Diferido recebido', brl(b.carried)],
                    ['Para o próximo período (mínimo de R$ 10)', brl(b.deferred)],
                    ['Pagamento registrado', b.paid === null ? 'Não informado' : brl(b.paid)],
                    ['Saldo a recolher', brl(b.balance)],
                  ]}
                />
                <Issues items={b.issues} />
                <Assessments
                  items={list.filter((a) => a.month === b.month && a.code === b.code)}
                  rows={rows}
                />
              </div>
            </details>
          ))}
          {!bills.length && (
            <Empty>
              Não há DARF calculado para o período. Confira a cobertura e a classificação das operações.
            </Empty>
          )}
        </section>
      )}
      {section === 'obrigacoes' && (
        <section id="tax-obligations" tabIndex={-1} className="card">
          <div className="heading">
            <h2>Declaração mensal de criptoativos</h2>
            <External href={sources.cripto}>Manuais da Receita</External>
          </div>
          <p className="hint">
            Até junho de 2026: IN 1.888. Desde julho de 2026: DeCripto. No e-CAC, acesse Cobrança e
            Fiscalização → Controle de Entrega de Declarações → Obrigação Acessória e escolha o
            formulário do período.
          </p>
          {obligations.map((o) => (
            <details className="taxItem" key={o.month}>
              <summary>
                <span>
                  {months[o.month]} · {o.regime}
                  <small>
                    Volume: <span className="sensitive">{brl(o.volume)}</span>
                  </small>
                </span>
                <span>
                  {o.required === null ? 'Pendente' : o.required ? 'Informar' : 'Sem obrigação da PF'}
                  <small>Limite: {brl(o.limit)}</small>
                </span>
              </summary>
              <div className="taxDetail">
                <p>{o.responsible}</p>
                <p>Prazo de referência: {day(o.deadline)}</p>
                <Issues items={o.issues} />
                <EventRows rows={rows.filter((t) => t.eventIds.some((id) => o.eventIds.includes(id)))} />
              </div>
            </details>
          ))}
          {!obligations.length && (
            <Empty>
              Sem operações informativas identificadas. Confira a custódia e as transferências.
            </Empty>
          )}
          {!historical && <CryptoExport view={view} month={month} />}
        </section>
      )}
      {section !== 'obrigacoes' && section !== 'darf' && section !== 'declaracao' && list.length > 0 && (
        <section id="tax-assessments" tabIndex={-1} className="card">
          <h2>Apuração {section === 'exterior' ? 'anual' : 'por modalidade'}</h2>
          <Assessments items={list} rows={rows} />
        </section>
      )}
      <section id="tax-rows" tabIndex={-1} className="card">
        <div className="heading">
          <h2>Memória de cálculo</h2>
          <small>{rows.length} registros · BRL</small>
        </div>
        <p className="hint">
          Abra um lançamento para ver origem, regra e valores. Traço indica campo não aplicável ou sem
          valor disponível; consulte as pendências.
        </p>
        <EventRows rows={rows} />
        {!rows.length && (
          <Empty>
            Nenhum lançamento classificado nesta ficha para o período. Consulte o informe anual para
            revisar itens sem classificação.
          </Empty>
        )}
      </section>
    </>
  )
}
function TaxYear({ year, section, month }: { year: number; section: string; month: number }) {
  const { state, accounts, assets } = usePortfolio()
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<TaxView>()
  const { data: previous } = useQuery({
    queryKey: ['tax', state.email, year - 1, 0],
    queryFn: () => request<TaxView>(`tax?year=${year - 1}`),
    enabled: year > 2024 && !revision && !editing,
    retry: false,
    gcTime: 0,
  })
  const {
    data: view,
    error,
    refetch,
  } = useQuery({
    queryKey: ['tax', state.email, year, revision],
    queryFn: () => request<TaxView>(`tax?year=${year}${revision ? `&revision=${revision}` : ''}`),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: !editing,
    refetchInterval: !editing && !revision ? 60_000 : false,
  })
  if (!view || error)
    return (
      <Empty>
        {error ? (
          <>
            <p>{error.message}</p>
            <button
              className="btn"
              type="button"
              onClick={() => {
                setRevision(0)
                refetch()
              }}
            >
              Tentar novamente
            </button>
          </>
        ) : (
          'Recalculando o histórico fiscal…'
        )}
      </Empty>
    )
  const { report: r } = view
  const draft =
    previous && !view.revision && previous.report.year === year - 1 ? priorDraft(previous) : null
  const counts = new Set([
    ...r.issues,
    ...r.rows.flatMap((t) => t.issues),
    ...r.positions.flatMap((t) => t.issues),
    ...r.assessments.flatMap((t) => t.issues),
    ...r.bills.flatMap((t) => t.issues),
    ...r.obligations.flatMap((t) => t.issues),
    ...r.declaration.flatMap((t) => t.issues),
  ])
  const status = revision
    ? `Versão arquivada ${revision}`
    : view.changed
      ? 'Revisão necessária'
      : view.revision
        ? `Versão ${view.revision}`
        : 'Prévia não confirmada'
  const first = r.rows.at(0),
    last = r.rows.at(-1)
  return (
    <>
      <section className="card taxStatus">
        <div className="heading">
          <div>
            <h2>{status}</h2>
            <p className="hint">
              {view.settings.complete ? 'Cobertura conferida' : 'Cobertura parcial'} ·{' '}
              {first && last ? `${day(first.date)} a ${day(last.date)}` : 'Sem lançamentos neste ano'} ·{' '}
              {r.version}
            </p>
          </div>
          <div className="actions">
            {revision ? (
              <button type="button" className="btn" onClick={() => setRevision(0)}>
                Voltar à apuração atual
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={() => setEditing(view)}>
                <Settings2 size={16} />
                Dados fiscais
              </button>
            )}
          </div>
        </div>
        {draft && previous && (
          <button
            className="link mt-3"
            type="button"
            onClick={() => setEditing({ ...view, settings: draft })}
          >
            Revisar saldos e cadastros de {year - 1} · versão {previous.revision}
          </button>
        )}
        {year === 2026 && ['declaracao', 'informe'].includes(section) && (
          <p className="hint mt-3">
            Ano em curso. Confira os códigos no programa de 2027 e revise dividendos e tributação mínima
            de altas rendas fora desta prévia.
          </p>
        )}
        {view.changed && <Issues items={view.differences} />}
        {counts.size > 0 ? (
          <details>
            <summary className="warn">
              {counts.size} {counts.size === 1 ? 'ponto' : 'pontos'} para conferir
            </summary>
            <Issues items={[...counts]} />
          </details>
        ) : (
          <p className="positive">Sem pendências identificadas nos dados avaliados.</p>
        )}
        {view.history.length > 0 && (
          <details className="taxHistory">
            <summary>
              <History size={15} /> Histórico de versões
            </summary>
            {view.history.map((h) => (
              <button
                type="button"
                key={h.revision}
                className="link"
                onClick={() => setRevision(h.revision)}
              >
                Versão {h.revision} · {new Date(h.at).toLocaleDateString('pt-BR')} · {h.reason}
              </button>
            ))}
            {revision !== 0 && <Issues items={view.differences} />}
          </details>
        )}
      </section>
      <TaxSummary view={view} section={section} month={month} />
      {['informe', 'declaracao', 'obrigacoes'].includes(section) && (
        <div className="actions taxExports">
          <button
            type="button"
            className="btn"
            onClick={() =>
              download(
                `vertice-ir-${year}.csv`,
                fiscalCsv(view, assets, accounts),
                'text/csv;charset=utf-8',
              )
            }
          >
            <Download size={16} />
            Planilha anual (CSV)
          </button>
          {section !== 'obrigacoes' && (
            <button type="button" className="btn" onClick={() => window.print()}>
              <Printer size={16} />
              Imprimir / PDF
            </button>
          )}
        </div>
      )}
      <Worksheet
        view={view}
        month={month}
        section={section}
        historical={!!revision}
        key={`${section}:${month}:${revision}`}
      />
      {editing && (
        <TaxEditor
          view={editing}
          close={() => setEditing(undefined)}
          saved={() => {
            setEditing(undefined)
            refetch()
          }}
        />
      )}
    </>
  )
}
export function TaxPage({ section }: { section?: string }) {
  const { demo, open } = usePortfolio()
  const [year, setYear] = useState(() => {
    const y = parseInt(sessionStorage.getItem('irYear') ?? '2026', 10)
    return [2024, 2025, 2026].includes(y) ? y : 2026
  })
  const [month, setMonth] = useState(() => {
    const m = parseInt(sessionStorage.getItem('irMonth') ?? '0', 10)
    return months[m] ? m : 0
  })
  const [key, title, subtitle] = taxPages.find(([k]) => k === section) ?? taxPages[0]
  const annual = ['informe', 'declaracao', 'exterior'].includes(key)
  const source =
    key === 'exterior'
      ? sources.exterior
      : key === 'cripto' || key === 'obrigacoes'
        ? sources.cripto
        : annual
          ? sources.irpf
          : sources.bolsa
  return (
    <div className="taxPage">
      <div className="titleBar">
        <div>
          <small className="taxEyebrow">Imposto de Renda · Pessoa física</small>
          <h1>{title}</h1>
        </div>
        <div className="actions taxFilters">
          <label>
            Ano-calendário
            <select
              value={year}
              onChange={(e) => {
                sessionStorage.setItem('irYear', e.target.value)
                setYear(parseInt(e.target.value, 10))
              }}
            >
              {[2026, 2025, 2024].map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
          </label>
          {!annual && (
            <label>
              Competência
              <select
                value={month}
                onChange={(e) => {
                  sessionStorage.setItem('irMonth', e.target.value)
                  setMonth(parseInt(e.target.value, 10))
                }}
              >
                {months.map((m, i) => (
                  <option value={i} key={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>
      <div className="heading muted">
        <p>
          {subtitle} Exercício {year + 1}.
        </p>
        <External href={source}>Fonte oficial</External>
      </div>
      {demo ? (
        <section className="card welcome">
          <h2>Entre para consultar seu imposto</h2>
          <p className="muted">A carteira de demonstração não integra a apuração fiscal.</p>
          <button className="btn primary" type="button" onClick={() => open('login')}>
            Acessar minha carteira
          </button>
        </section>
      ) : (
        <TaxYear year={year} section={key} month={month} key={year} />
      )}
    </div>
  )
}
