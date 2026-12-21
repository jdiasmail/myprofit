import type { TaxView } from '@carteira/domain'
import { cryptoFile } from '@carteira/domain/decripto'
import { useState } from 'react'
import { download, months } from './tax-format'
import { usePortfolio } from './ui'

export function CryptoExport({ view, month }: { view: TaxView; month: number }) {
  const { state, account } = usePortfolio()
  const [issues, setIssues] = useState<string[]>([])
  const info = view.report.obligations.find((o) => o.month === month)
  const ids = new Set(info?.eventIds ?? [])
  const used = new Set(
    view.report.rows.filter((r) => r.eventIds.some((id) => ids.has(id))).map((r) => r.accountId),
  )
  const foreign = view.settings.accounts.filter((a) => a.custody === 'FOREIGN' && used.has(a.accountId))
  if (!month)
    return (
      <p className="hint">
        Selecione uma competência para conferir a disponibilidade do arquivo mensal.
      </p>
    )
  if (!info?.required) return null
  if (view.changed || !view.revision)
    return (
      <p className="warn">Revise os dados e confirme uma versão atual antes de preparar o arquivo.</p>
    )
  const modern = view.report.year === 2026 && month >= 7
  if (!foreign.length)
    return (
      <p className="hint">
        Use o formulário da Receita para esta competência. A geração local exige uma prestadora
        estrangeira identificada.
      </p>
    )
  return (
    <form
      className="taxForm"
      onSubmit={(event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const exchanges = Object.fromEntries(
          foreign.map((a) => [
            a.accountId,
            { name: String(data.get(`name${a.accountId}`)), url: String(data.get(`url${a.accountId}`)) },
          ]),
        )
        const result = cryptoFile(state, view, month, exchanges)
        setIssues(result.issues)
        if (result.text)
          download(
            `${modern ? 'decripto' : 'in1888'}-${view.report.year}-${String(month).padStart(2, '0')}.txt`,
            result.text,
            'text/plain;charset=utf-8',
          )
      }}
    >
      <h2>
        Arquivo {modern ? 'DeCripto' : 'IN 1.888'} · {months[month]}
      </h2>
      <p className="hint">
        {modern
          ? 'DeCripto, capítulo 5: compras, vendas, permutas, airdrop e staking.'
          : 'Leiaute 1.2: vendas, entradas e retiradas.'}{' '}
        Somente em prestadora estrangeira. Validação local, sem transmissão. Confira o arquivo no
        validador da Receita. Os campos abaixo não são armazenados.
      </p>
      {foreign.map((a) => (
        <div key={a.accountId} className="formGrid">
          <label>
            Prestadora · {a.country}
            <input
              required
              name={`name${a.accountId}`}
              maxLength={60}
              defaultValue={account(a.accountId)?.broker}
            />
          </label>
          <label>
            URL oficial da prestadora
            <input required type="url" name={`url${a.accountId}`} maxLength={80} />
          </label>
        </div>
      ))}
      <label className="check">
        <input type="checkbox" required />
        Conferi a competência, a identificação das prestadoras e os valores com os comprovantes.
      </label>
      {issues.map((i) => (
        <p key={i} className="warn">
          {i}
        </p>
      ))}
      <button type="submit" className="btn">
        Validar e baixar TXT
      </button>
    </form>
  )
}
