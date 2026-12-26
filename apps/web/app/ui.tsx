import type { Asset, Base, EventInput, State } from '@carteira/domain/types'
import { Decimal } from 'decimal.js'
import { Bitcoin, ChevronRight, Layers, X } from 'lucide-react'
import { createContext, type ReactNode, useContext, useEffect, useRef } from 'react'

export const D = Decimal.clone({ precision: 50 })
export const money = (value?: string | null, base: Base = 'USD', places = 2) => {
  if (value == null) return '—'
  const x = new D(value)
  return `${x.lt(0) ? '−' : ''}${base === 'USD' ? 'US$' : 'R$'} ${format(x.abs().toFixed(places), places, places)}`
}
export function format(value?: string | null, max = 12, min = 0) {
  if (value == null) return '—'
  const [whole, part] = new D(value).toFixed(max).split('.')
  const frac = (part ?? '').replace(/0+$/, '').padEnd(min, '0')
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (frac ? `,${frac}` : '')
}
export const pct = (value?: string | null) =>
  value == null ? '—' : `${format(new D(value).times(100).toString(), 2, 2)}%`
export const tone = (v?: string | null) =>
  !v || new D(v).isZero() ? '' : new D(v).gt(0) ? 'positive' : 'negative'
export const date = (iso: string) => new Date(iso).toLocaleDateString('pt-BR')
export const kinds = [
  'Ação brasileira',
  'Ação internacional',
  'ETF',
  'BDR',
  'ADR',
  'FII',
  'Criptomoeda',
  'Stablecoin',
  'Título público',
  'Renda fixa',
  'Opção',
  'Moeda fiduciária',
  'Caixa',
  'Outro',
]
export const labels: Record<EventInput['type'], string> = {
  BUY: 'Compra',
  SELL: 'Venda',
  SWAP: 'Permuta',
  FX_CONVERSION: 'Conversão de moeda',
  DEPOSIT: 'Aporte',
  WITHDRAWAL: 'Retirada',
  TRANSFER: 'Transferência',
  FEE: 'Despesa',
  DIVIDEND: 'Dividendo',
  INTEREST: 'Juros',
  STAKING_REWARD: 'Staking',
  AIRDROP: 'Airdrop',
  SPLIT: 'Desdobramento',
  REVERSE_SPLIT: 'Grupamento',
  STOCK_DIVIDEND: 'Bonificação',
  CORPORATE_ACTION: 'Evento societário',
  TAX: 'Imposto',
  ADJUSTMENT: 'Ajuste',
  OPTION_EXERCISE: 'Exercício de opção',
  OPTION_EXPIRATION: 'Vencimento de opção',
  OPENING_BALANCE: 'Saldo inicial',
}

export type Popup =
  | 'login'
  | 'register'
  | 'event'
  | 'account'
  | 'rename-account'
  | 'asset'
  | 'import'
  | 'price'
  | 'holding'
  | 'reverse'
  | 'correct'
  | 'profile'
  | 'ptax-backfill'
export type Action = {
  type: Popup
  assetId?: string
  accountId?: string
  id?: string
  adjustment?: boolean
  income?: boolean
  month?: string
  sessionDate?: string
}
type Portfolio = {
  state: State
  demo: boolean
  open: (type: Popup, options?: Omit<Action, 'type'>) => void
  go: (route: string) => void
  save: (path: string, data: unknown) => Promise<void>
  refresh: () => Promise<unknown>
  logout: () => Promise<void>
}
export const PortfolioContext = createContext<Portfolio | null>(null)
export function usePortfolio() {
  const ctx = useContext(PortfolioContext)
  if (!ctx) throw new Error('Carteira indisponível')
  const { state } = ctx
  const { report, assets, accounts } = state
  return {
    ...ctx,
    ...state,
    ...report,
    cash: (value?: string | null, digits = 2) => money(value, report.base, digits),
    asset: (id?: string) => assets.find((a) => a.id === id),
    account: (id?: string) => accounts.find((a) => a.id === id),
  }
}
export async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    cache: 'no-store',
    ...(body === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const json = await response.json().catch(() => null)
  if (!response.ok)
    throw Object.assign(new Error(json?.error ?? 'Não foi possível conectar à API.'), {
      status: response.status,
    })
  return json as T
}
export function AssetIcon({ item }: { item?: Asset }) {
  const ticker = item?.ticker.toUpperCase()
  return ticker === 'BTC' ? (
    <span className="assetIcon btc">
      <Bitcoin size={22} strokeWidth={2.6} />
    </span>
  ) : ticker === 'IBIT' ? (
    <span className="assetIcon ibit">iS</span>
  ) : (
    <span className="assetIcon">{ticker?.slice(0, 2) ?? <Layers size={18} />}</span>
  )
}
export function AssetLabel({ id }: { id: string }) {
  const { asset, issues } = usePortfolio()
  const item = asset(id)
  return (
    <span className="assetLabel">
      <AssetIcon item={item} />
      <span>
        <strong>{item?.ticker ?? id}</strong>
        <small>{item?.name}</small>
        {issues.some((i) => i.code === 'ESTIMATED' && i.assetId === id) && (
          <small className="warn">Cotação estimada</small>
        )}
      </span>
    </span>
  )
}
export function Modal({
  title,
  children,
  close,
  wide = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return (
    <dialog aria-label={title} ref={ref} onCancel={close} className={wide ? 'wide' : ''}>
      <div className="dialogHead">
        <h2>{title}</h2>
        <button type="button" className="icon" aria-label="Fechar" onClick={close}>
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}
export function CardTitle({
  title,
  action,
  children,
}: {
  title: string
  action?: [string, string]
  children?: ReactNode
}) {
  const { go } = usePortfolio()
  return (
    <div className="heading">
      <h2>{title}</h2>
      {children}
      {action && (
        <button className="link" type="button" onClick={() => go(action[1])}>
          {action[0]} <ChevronRight size={15} />
        </button>
      )}
    </div>
  )
}
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd className="sensitive">{v}</dd>
        </div>
      ))}
    </dl>
  )
}
