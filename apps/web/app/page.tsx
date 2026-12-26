'use client'

import { type DemoPortfolio, demoPortfolios } from '@carteira/domain'
import type { Base, State } from '@carteira/domain/types'
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeftRight,
  Bell,
  BriefcaseBusiness,
  ChartNoAxesCombined,
  Check,
  ChevronRight,
  CircleUserRound,
  Eye,
  EyeOff,
  FileUp,
  FolderOpen,
  Gauge,
  Grid2x2,
  LoaderCircle,
  LogIn,
  Menu,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  Sun,
  Wallet,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { Dashboard, Exposures, Performance, Positions } from './dashboard'
import { Dialogs } from './forms'
import { AssetPage, Audit, Catalog, Market, Transactions } from './pages'
import { TaxMenu } from './tax-menu'
import { TaxPage } from './tax-page'
import { type Action, PortfolioContext, request } from './ui'

const pages = [
  { key: 'inicio', label: 'Visão geral', icon: Grid2x2 },
  { key: 'carteira', label: 'Carteira', icon: BriefcaseBusiness },
  { key: 'exposicao', label: 'Exposição', icon: ScanSearch },
  { key: 'resultados', label: 'Rentabilidade', icon: ChartNoAxesCombined },
  { key: 'negociacoes', label: 'Negociações', icon: ArrowLeftRight },
  { key: 'conciliacao', label: 'Conciliação', icon: ShieldCheck },
  { key: 'cadastros', label: 'Cadastros', icon: FolderOpen },
  { key: 'mercado', label: 'Dados de mercado', icon: Gauge },
]
function Brand() {
  return (
    <a href="#inicio" className="brand">
      <svg viewBox="0 0 36 30" width="35" height="30" aria-hidden="true" fill="currentColor">
        <path d="M0 2h8l10 18-4 7zm12 0h8l4 7-4 7zm16 0h8L22 27h-7z" />
      </svg>
      Vértice
    </a>
  )
}
const demoIds = Object.keys(demoPortfolios) as DemoPortfolio[]

function Workspace() {
  const client = useQueryClient()
  const [base, setBase] = useState<Base>('USD')
  const [portfolio, setPortfolio] = useState<DemoPortfolio>('brasil')
  const [route, setRoute] = useState('inicio')
  const [light, setLight] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [compact, setCompact] = useState(false)
  const [action, setAction] = useState<Action>()
  const [updating, setUpdating] = useState(false)
  const [notice, setNotice] = useState('')
  const { data, error, refetch } = useQuery({
    queryKey: ['state', base, portfolio],
    queryFn: async () => {
      try {
        return { state: await request<State>(`state?base=${base}`), demo: false }
      } catch (e) {
        if ((e as { status?: number }).status !== 401) throw e
      }
      return { state: await request<State>(`demo?base=${base}&portfolio=${portfolio}`), demo: true }
    },
    retry: false,
    gcTime: 0,
    staleTime: 30000,
    refetchOnWindowFocus: (query) => query.state.data?.demo !== true,
    refetchOnReconnect: (query) => query.state.data?.demo !== true,
    refetchInterval: (query) => (query.state.data?.demo === false ? 60_000 : false),
  })
  useEffect(() => {
    const routeChanged = () => {
      setRoute(location.hash.slice(1) || 'inicio')
      setDrawer(false)
      setAction(undefined)
      window.scrollTo(0, 0)
    }
    routeChanged()
    setLight(localStorage.getItem('theme') === 'light')
    window.addEventListener('hashchange', routeChanged)
    return () => window.removeEventListener('hashchange', routeChanged)
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 3500)
    return () => clearTimeout(timer)
  }, [notice])
  if (error || !data)
    return (
      <div className="loading">
        <Brand />
        {error ? (
          <>
            <p>{error.message}</p>
            <button type="button" className="btn" onClick={() => refetch()}>
              Tentar novamente
            </button>
          </>
        ) : (
          <LoaderCircle size={20} className="animate-spin" />
        )}
      </div>
    )
  const { state, demo } = data
  const { issues } = state.report
  const [key, id] = route.split('/')
  const current = pages.find((p) => p.key === key)
  const go = (path: string) => {
    setDrawer(false)
    setAction(undefined)
    location.hash = path
  }
  const open = (type: Action['type'], options = {}) => {
    setDrawer(false)
    setAction({ type: demo && !['login', 'register'].includes(type) ? 'login' : type, ...options })
  }
  async function save(path: string, payload: unknown) {
    await request(path, payload)
    const auth = path === 'register' || path === 'login'
    setAction(undefined)
    if (auth) go('inicio')
    await refetch()
    void client.invalidateQueries({ queryKey: ['evolution'] })
    void client.invalidateQueries({ queryKey: ['closes'] })
    await client.invalidateQueries({ queryKey: ['reconciliation'] })
    setNotice(
      auth
        ? 'Sua carteira está pronta.'
        : path === 'imports/confirm'
          ? 'Importação confirmada. Confira a conciliação.'
          : path === 'accounts/rename'
            ? 'Conta renomeada.'
            : 'Registro salvo. Carteira recalculada.',
    )
  }
  async function updateQuotes() {
    setUpdating(true)
    try {
      const result = await request<{
        updated: number
        unchanged: number
        failed: number
        cached: number
      }>('quotes/refresh', {})
      await refetch()
      void client.invalidateQueries({ queryKey: ['catalog-quote'] })
      void client.invalidateQueries({ queryKey: ['closes'] })
      void client.invalidateQueries({ queryKey: ['evolution'] })
      setNotice(
        `Cotações: ${result.updated} novas · ${result.unchanged} sem alteração · ${result.cached} em cache · ${result.failed} falhas`,
      )
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Não foi possível atualizar as cotações.')
    } finally {
      setUpdating(false)
    }
  }
  async function logout() {
    await request('logout', {})
    setAction(undefined)
    setBase('USD')
    go('inicio')
    await refetch()
  }
  return (
    <PortfolioContext.Provider value={{ state, demo, open, go, save, refresh: refetch, logout }}>
      <div
        className={`workspace ${light ? 'light' : ''} ${hidden ? 'hiddenNumbers' : ''} ${compact ? 'compact' : ''} ${drawer ? 'opened' : ''}`}
      >
        {drawer && (
          <button
            type="button"
            aria-label="Fechar menu"
            className="scrim"
            onClick={() => setDrawer(false)}
          />
        )}
        <aside>
          <div className="sideTop">
            <Brand />
            <button
              type="button"
              aria-label="Fechar menu"
              className="icon mobile"
              onClick={() => setDrawer(false)}
            >
              <X size={18} />
            </button>
          </div>
          <nav>
            {pages.map(({ key: k, label, icon: Icon }, i) => (
              <div key={k}>
                {i === 0 && <div className="group">Portfólio</div>}
                {i === 4 && <div className="group">Gestão</div>}
                <a
                  className={key === k || (key === 'ativo' && k === 'carteira') ? 'current' : ''}
                  href={`#${k}`}
                >
                  <Icon size={18} />
                  {label}
                  {k === 'conciliacao' && issues.length > 0 && (
                    <span className="count">{issues.length}</span>
                  )}
                </a>
              </div>
            ))}
            <TaxMenu active={key === 'ir' ? (id ?? 'darf') : undefined} />
          </nav>
          <button className="user" type="button" onClick={() => open(demo ? 'register' : 'profile')}>
            <span className="avatar">
              <CircleUserRound size={20} />
            </span>
            <span>
              <strong>{demo ? 'Visitante' : state.email}</strong>
              <small>{demo ? 'Criar minha conta' : 'Minha conta'}</small>
            </span>
            <ChevronRight size={16} />
          </button>
        </aside>
        <div className="content">
          <header>
            <button
              type="button"
              aria-label="Alternar painel"
              className="icon desktop"
              onClick={() => setCompact(!compact)}
            >
              <PanelLeft size={18} />
            </button>
            <button
              type="button"
              aria-label="Abrir menu"
              className="icon mobile"
              onClick={() => setDrawer(true)}
            >
              <Menu size={21} />
            </button>
            <span className="mobile">
              <Brand />
            </span>
            <span className="divider desktop" />
            <Wallet size={17} className="desktop" />
            <strong className="portfolioName">
              {demo ? 'Carteira de referência' : 'Minha carteira'}
            </strong>
            {demo && <span className="demoTag">Demonstração</span>}
            <div className="right">
              {key === 'ir' ? (
                <span className="chip">BRL</span>
              ) : (
                <div className="switch">
                  {(['USD', 'BRL'] as const).map((currency) => (
                    <button
                      key={currency}
                      type="button"
                      title={currency}
                      aria-pressed={state.report.base === currency}
                      onClick={() => setBase(currency)}
                    >
                      {currency}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                className="icon hideMoney"
                aria-label={hidden ? 'Mostrar valores' : 'Ocultar valores'}
                onClick={() => setHidden(!hidden)}
              >
                {hidden ? <EyeOff size={19} /> : <Eye size={19} />}
              </button>
              <button
                type="button"
                className="icon"
                aria-label={light ? 'Tema escuro' : 'Tema claro'}
                onClick={() => {
                  setLight(!light)
                  localStorage.setItem('theme', light ? 'dark' : 'light')
                }}
              >
                {light ? <Moon size={18} /> : <Sun size={19} />}
              </button>
              <button
                type="button"
                className="icon bell"
                aria-label="Ver alertas de conciliação"
                onClick={() => go('conciliacao')}
              >
                <Bell size={18} />
                {issues.length > 0 && <i />}
              </button>
              {demo && (
                <>
                  <span className="divider" />
                  <button type="button" className="login" onClick={() => open('login')}>
                    <LogIn size={16} />
                    Entrar
                  </button>
                </>
              )}
            </div>
          </header>
          <main>
            {demo && (
              <div className="actions demoPicker">
                <label htmlFor="demo-portfolio">Carteira de exemplo</label>
                <select
                  id="demo-portfolio"
                  value={portfolio}
                  onChange={(event) => {
                    setPortfolio(event.target.value as DemoPortfolio)
                    go('inicio')
                  }}
                >
                  {demoIds.map((id) => (
                    <option key={id} value={id}>
                      {demoPortfolios[id]}
                    </option>
                  ))}
                </select>
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    const alternatives = demoIds.filter((id) => id !== portfolio)
                    setPortfolio(alternatives[Math.floor(Math.random() * alternatives.length)])
                    go('inicio')
                  }}
                >
                  Sortear outra
                </button>
              </div>
            )}
            {key !== 'ativo' && key !== 'ir' && (
              <div className="titleBar">
                <h1>{current?.label ?? 'Visão geral'}</h1>
                <div className="actions">
                  {!demo &&
                    (key === 'inicio' || key === 'mercado') &&
                    state.assets.some(
                      (a) =>
                        a.catalogId && /^(us|b3|coingecko):/.test(a.catalogId) && a.kind !== 'Opção',
                    ) && (
                      <button className="btn" type="button" onClick={updateQuotes} disabled={updating}>
                        <RefreshCw size={15} className={updating ? 'animate-spin' : ''} />
                        {updating ? 'Atualizando…' : 'Atualizar cotações'}
                      </button>
                    )}
                  {key === 'cadastros' ? (
                    <>
                      <button className="btn" type="button" onClick={() => open('account')}>
                        <Plus size={16} />
                        Nova conta
                      </button>
                      <button className="btn primary" type="button" onClick={() => open('asset')}>
                        <Plus size={16} />
                        Novo ativo
                      </button>
                    </>
                  ) : key === 'mercado' ? (
                    <>
                      <button className="btn" type="button" onClick={() => open('holding')}>
                        <Plus size={16} />
                        Composição
                      </button>
                      <button className="btn primary" type="button" onClick={() => open('price')}>
                        <Plus size={16} />
                        Cotação
                      </button>
                    </>
                  ) : (
                    <>
                      <button className="btn" type="button" onClick={() => open('import')}>
                        <FileUp size={16} />
                        Importar
                      </button>
                      <button type="button" className="btn primary" onClick={() => open('event')}>
                        <Plus size={17} />
                        Nova operação
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
            {key !== 'ir' && state.prices.some((p) => p.quality === 'ESTIMATED') && (
              <p className="warn">
                O histórico contém cotações estimadas. As avaliações e a rentabilidade nas datas afetadas
                são estimativas.{' '}
                <a href="#mercado" className="link">
                  Conferir fontes
                </a>
              </p>
            )}
            {key === 'ir' ? (
              <TaxPage section={id} key={demo ? 'demo' : state.email} />
            ) : key === 'carteira' ? (
              <Positions />
            ) : key === 'ativo' ? (
              <AssetPage id={id} />
            ) : key === 'exposicao' ? (
              <Exposures />
            ) : key === 'resultados' ? (
              <Performance />
            ) : key === 'negociacoes' ? (
              <Transactions />
            ) : key === 'conciliacao' ? (
              <Audit />
            ) : key === 'cadastros' ? (
              <Catalog />
            ) : key === 'mercado' ? (
              <Market />
            ) : (
              <Dashboard />
            )}
            <footer>
              <span>
                Vértice · {key === 'ir' ? 'Imposto de Renda' : `Metodologia ${state.report.version}`}
              </span>
              <span>
                {demo
                  ? 'Demonstração • Ativos e cotações fictícios'
                  : key === 'ir'
                    ? 'Apoio ao preenchimento • Sem transmissão'
                    : 'Indicadores gerenciais • Não fiscais'}
              </span>
            </footer>
          </main>
        </div>
        {action && <Dialogs action={action} key={action.type} close={() => setAction(undefined)} />}
        {notice && (
          <div role="status" className="toast">
            <Check size={17} />
            {notice}
          </div>
        )}
      </div>
    </PortfolioContext.Provider>
  )
}
export default function Page() {
  const [client] = useState(() => new QueryClient())
  return (
    <QueryClientProvider client={client}>
      <Workspace />
    </QueryClientProvider>
  )
}
