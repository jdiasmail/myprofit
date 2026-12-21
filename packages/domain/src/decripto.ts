import { D } from './math.ts'
import type { TaxView } from './tax-contract.ts'
import type { Ledger } from './tax-replay.ts'

type Exchange = { name: string; url: string }
type FileResult = { text: string | null; issues: string[] }
const regions = new Intl.DisplayNames('pt-BR', { type: 'region', fallback: 'none' })
const dateBR = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' })

function validText(value: string, max: number) {
  return value.length > 0 && value.length <= max && !/[|'\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
}

function validAddress(value: string) {
  if (!validText(value, 80) || !/^https?:\/\//i.test(value) || /\s/.test(value)) return false
  const url = URL.parse(value)
  return url && !url.username && !url.password && url.hostname.includes('.')
}

// O tamanho máximo inclui a vírgula. Nunca truncar quantidades nem transformar
// uma operação positiva em zero para fazê-la caber no registro.
function numeric(value: string | null | undefined, kind: 'fee' | 'quantity' | 'gross') {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value)) return null
  const n = new D(value)
  if (kind === 'quantity' && n.decimalPlaces() > 10) return null
  const result = kind === 'quantity' ? n.toFixed() : n.toFixed(2, D.ROUND_HALF_UP)
  if (kind !== 'fee' && new D(result).isZero()) return null
  const limit = kind === 'quantity' ? 26 : kind === 'gross' ? 15 : 10
  return result.length <= limit ? result.replace('.', ',') : null
}

// Capítulo 5 (usuário de exchange no exterior), não o arquivo da prestadora.
// A obrigação é mensal: uma linha não representável bloqueia o arquivo inteiro.
export function cryptoFile(
  data: Ledger,
  view: TaxView,
  month: number,
  exchanges: Record<string, Exchange>,
): FileResult {
  const { report, settings } = view
  const year = report.year
  const obligation = report.obligations.find((o) => o.month === month)
  if (!obligation?.required || !settings.complete || !settings.resident || view.changed)
    return {
      text: null,
      issues: ['Confirme a cobertura e a obrigação da competência antes de gerar o arquivo.'],
    }
  if (![2024, 2025, 2026].includes(year) || !Number.isInteger(month) || month < 1 || month > 12)
    return { text: null, issues: ['Competência sem leiaute validado.'] }
  const modern = year === 2026 && month >= 7
  const symbolLimit = modern && month === 12 ? 50 : 10
  const period = `${year}-${String(month).padStart(2, '0')}-`
  const issues = new Set<string>()
  const lines: string[] = []
  const events = new Map(data.events.map((e) => [e.id, e]))
  const accounts = new Map(settings.accounts.map((a) => [a.accountId, a]))
  const assets = new Map(data.assets.map((a) => [a.id, a]))
  const kinds = new Map(settings.assets.map((a) => [a.assetId, a.kind]))
  const registered = new Set(data.accounts.map((a) => a.id))
  const rows = new Map(
    report.rows
      .filter((r) => r.type !== 'FEE_SALE' && r.eventIds.length === 1)
      .map((r) => [r.eventIds[0], r]),
  )
  const seen = new Set<string>()
  let volume = new D('0')
  for (const id of obligation.eventIds) {
    const event = events.get(id)
    const row = rows.get(id)
    if (
      !event ||
      !row ||
      seen.has(id) ||
      !registered.has(event.accountId) ||
      row.accountId !== event.accountId ||
      row.assetId !== event.assetId ||
      row.type !== event.type ||
      !row.date.startsWith(period) ||
      row.date !== dateBR.format(new Date(event.at))
    ) {
      issues.add('Memória divergente ou operação duplicada. Atualize a apuração.')
      continue
    }
    seen.add(id)
    const { accountId, type } = event
    const account = accounts.get(accountId)
    if (
      account?.custody === 'BR' &&
      (!event.toAccountId || accounts.get(event.toAccountId)?.custody === 'BR')
    )
      continue
    if (account?.custody !== 'FOREIGN' || event.toAccountId) {
      issues.add(
        'Há transferência entre contas ou operação sem exchange estrangeira. Use o formulário da Receita para a competência.',
      )
      continue
    }
    const { country } = account
    const name = exchanges[accountId]?.name.trim() ?? ''
    const url = exchanges[accountId]?.url.trim() ?? ''
    if (
      !/^[A-Z]{2}$/.test(country) ||
      ['BR', 'ZZ'].includes(country) ||
      !regions.of(country) ||
      !validText(name, 60) ||
      !validAddress(url)
    ) {
      issues.add(
        'Confira país, nome (até 60 caracteres) e URL pública da exchange estrangeira (até 80).',
      )
      continue
    }
    const asset = assets.get(event.assetId)
    const qty = numeric(event.quantity, 'quantity')
    const gross = numeric(row.gross, 'gross')
    const fee = numeric(row.fees, 'fee')
    if (!asset || !validText(asset.ticker, symbolLimit) || !qty || !fee || !gross || !row.gross) {
      issues.add(
        'Confira símbolo, quantidade positiva de até 10 casas, valor em reais e taxas nos limites do leiaute.',
      )
      continue
    }
    const date = row.date.split('-').reverse().join('')
    const exchange = [name, url, country]
    const original = [asset.ticker, qty]
    volume = volume.plus(row.gross)
    let fields: string[]
    if (type === 'SELL' || (type === 'BUY' && modern)) {
      fields = [type === 'SELL' ? '0120' : '0110', date, 'I', gross, fee, ...original]
    } else if (type === 'SWAP' && modern) {
      const other = assets.get(event.toAssetId ?? '')
      const received = numeric(event.toQuantity, 'quantity')
      if (
        !other ||
        !received ||
        !validText(other.ticker, 10) ||
        other.id === asset.id ||
        (kinds.has(other.id)
          ? kinds.get(other.id) !== 'CRYPTO'
          : !['Criptomoeda', 'Stablecoin', 'CRYPTO'].includes(other.kind))
      ) {
        issues.add('Confirme o criptoativo recebido na permuta, seu símbolo e sua quantidade.')
        continue
      }
      fields = ['0210', date, 'II', gross, fee, other.ticker, received, ...original, '']
    } else if (modern && (type === 'AIRDROP' || type === 'STAKING_REWARD')) {
      fields = ['0350', date, 'III', type === 'AIRDROP' ? '1' : '2', gross, fee, ...original, '']
    } else if (!modern && (type === 'WITHDRAWAL' || type === 'DEPOSIT')) {
      fields = [...(type === 'DEPOSIT' ? ['0410', date, 'IV'] : ['0510', date, 'V']), fee, ...original]
    } else {
      issues.add(
        modern
          ? 'Natureza não coberta pelo gerador. Preencha o formulário da DeCripto.'
          : 'O leiaute 1.2 não foi validado para todas as operações desta competência. Use o formulário da IN 1.888.',
      )
      continue
    }
    lines.push([...fields, ...exchange].join('|'))
  }
  if (
    !issues.size &&
    (!lines.length ||
      !obligation.volume ||
      !volume.eq(obligation.volume) ||
      !volume.gt(modern ? '35000' : '30000'))
  )
    issues.add('Volume do arquivo não confere com a obrigação da competência.')
  return { text: issues.size ? null : `${lines.join('\r\n')}\r\n`, issues: [...issues] }
}
