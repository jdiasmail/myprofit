import {
  cashEventCurrency,
  type EventInput,
  isSettlementAsset,
  settlementCurrency,
} from '@carteira/domain/types'
import { Download, LogOut } from 'lucide-react'
import { type FormEvent, type ReactNode, useState } from 'react'
import { AssetPicker, CatalogSearch } from './catalog'
import { Correction } from './correction'
import { Exchange } from './exchange'
import { DecimalInput, Field, now, Options } from './form-controls'
import { PtaxBackfill, PtaxField, type PtaxPolicy, PtaxProvenance, readPtax } from './ptax'
import {
  type Action,
  D,
  date,
  format,
  kinds,
  labels,
  Modal,
  type Popup,
  request,
  usePortfolio,
} from './ui'

const titles: Record<Popup, string> = {
  login: 'Entrar na Vértice',
  register: 'Criar minha conta',
  event: 'Nova operação',
  asset: 'Cadastrar ativo',
  account: 'Cadastrar conta',
  'rename-account': 'Renomear conta',
  price: 'Registrar cotação',
  holding: 'Composição de fundo',
  import: 'Importar operações',
  reverse: 'Estornar operação',
  correct: 'Editar negociação',
  profile: 'Minha conta',
  'ptax-backfill': 'Preencher câmbio pendente',
}
const paths: Record<Popup, string> = {
  login: 'login',
  register: 'register',
  event: 'events',
  asset: 'assets',
  account: 'accounts',
  'rename-account': 'accounts/rename',
  price: 'prices',
  holding: 'holdings',
  import: 'imports/confirm',
  reverse: 'reverse',
  correct: 'events/correct',
  profile: 'logout',
  'ptax-backfill': 'ptax/backfill/confirm',
}
function TradingFields({ action }: { action: Action }) {
  const { assets, accounts, byAccount, base } = usePortfolio()
  const [kind, setKind] = useState(action.income ? 'DIVIDEND' : action.adjustment ? 'ADJUSTMENT' : 'BUY')
  const [feeAsset, setFeeAsset] = useState('')
  const [mode, setMode] = useState('UNITS')
  const defaultCurrency = assets.find((a) => a.id === (action.assetId ?? assets[0]?.id))?.currency
  const [currencyCode, setCurrencyCode] = useState<string>(
    (action.income || action.sessionDate) && ['USD', 'BRL'].includes(defaultCurrency ?? '')
      ? (defaultCurrency ?? base)
      : base,
  )
  const [selected, setSelected] = useState(action.assetId ?? (action.income ? '' : assets[0]?.id))
  const [toAsset, setToAsset] = useState('')
  const [defaultAsset, setDefaultAsset] = useState('')
  const [at, setAt] = useState(() => (action.month || action.income ? '' : now()))
  const [manualFx, setManualFx] = useState('')
  const [fxPolicy, setFxPolicy] = useState<PtaxPolicy | ''>('')
  const { type } = action
  const instrument = assets.find((a) => a.id === selected)
  const nominal = type === 'price' ? settlementCurrency(instrument) : cashEventCurrency(instrument, kind)
  const unit = nominal ?? currencyCode
  const nominalFee = settlementCurrency(assets.find((a) => a.id === feeAsset)) === unit
  const assetOptions = assets.map((a): [string, string] => [
    a.id,
    `${a.ticker} · ${a.market} · ${a.name}`,
  ])
  const accountOptions = accounts.map((a): [string, string] => [a.id, `${a.name} · ${a.broker}`])
  const source = <Field title="Fonte" name="source" required placeholder="Nome do provedor" />
  const when = (
    <label>
      {action.income
        ? 'Data e hora do crédito'
        : action.month
          ? `Data e hora da cotação · ${action.sessionDate ?? action.month}`
          : 'Data e hora local'}
      <input
        name="at"
        min={
          action.sessionDate
            ? `${action.sessionDate}T00:00`
            : action.month
              ? `${action.month}-01T00:00`
              : undefined
        }
        max={
          action.sessionDate
            ? `${action.sessionDate}T23:59:59`
            : action.month
              ? `${action.month}-${new Date(Date.UTC(parseInt(action.month.slice(0, 4), 10), parseInt(action.month.slice(5), 10), 0)).getUTCDate()}T23:59:59`
              : undefined
        }
        type="datetime-local"
        step={1}
        required
        value={at}
        onChange={(e) => setAt(e.target.value)}
      />
    </label>
  )
  const currency = nominal ? (
    <div className="hint">
      <input type="hidden" name="currency" value={nominal} />
      <strong>Caixa em {nominal}</strong>
      <br />
      Cada unidade vale {nominal === 'USD' ? 'US$ 1,00' : 'R$ 1,00'}.{' '}
      {type === 'price'
        ? 'Só é preciso registrar o câmbio para avaliar em outra moeda.'
        : 'Informe o valor da operação em quantidade.'}
    </div>
  ) : (
    <Options
      key={currencyCode}
      name="currency"
      title="Moeda"
      options={['USD', 'BRL']}
      value={currencyCode}
      change={setCurrencyCode}
    />
  )
  const fx = (
    <>
      <DecimalInput
        title="Câmbio histórico (R$ por US$)"
        name="fx"
        placeholder="Opcional"
        value={manualFx}
        onValueChange={setManualFx}
      />
      <PtaxField at={at} policy={fxPolicy} change={setFxPolicy} manual={manualFx.trim()} />
    </>
  )
  const asset = (
    <AssetPicker
      title="Ativo"
      name="assetId"
      value={selected}
      change={(id) => {
        setSelected(id)
        const currency = assets.find((a) => a.id === id)?.currency
        if (action.income && (currency === 'BRL' || currency === 'USD')) setCurrencyCode(currency)
      }}
    />
  )
  const liquidAssets = assets.filter((a) => a.id !== selected && isSettlementAsset(a, currencyCode))
  const acct = (
    <Options
      title="Conta de origem"
      name="accountId"
      value={action.accountId}
      options={accountOptions}
    />
  )
  if (type === 'holding')
    return (
      <>
        <Options title="Fundo ou derivativo" name="fundId" options={assetOptions} />
        <Options title="Ativo subjacente" name="underlyingId" options={assetOptions} />
        <Options
          title="Método"
          name="mode"
          options={[
            ['UNITS', 'Unidades por cota'],
            ['WEIGHT', 'Peso (fração de 0 a 1)'],
            ['DELTA', 'Delta efetivo'],
          ]}
          change={setMode}
        />
        <Field
          title={mode === 'WEIGHT' ? 'Peso (0 a 1)' : mode === 'UNITS' ? 'Unidades por cota' : 'Delta'}
          name="value"
          dec
          signed={mode === 'DELTA'}
          required
        />
        {when}
        {source}
      </>
    )
  if (type === 'price')
    return (
      <>
        {action.sessionDate ? (
          <div>
            <input name="assetId" type="hidden" value={action.assetId} />
            <strong>
              {instrument?.ticker} · {instrument?.market}
            </strong>
            <p className="hint">{instrument?.name}</p>
          </div>
        ) : (
          asset
        )}
        {when}
        {action.sessionDate && (
          <label className="check full">
            <input name="confirmClose" type="checkbox" required />
            Confirmo a referência manual para {action.sessionDate}. O fechamento automático original não
            será alterado.
          </label>
        )}
        {!nominal && <Field title="Preço unitário" name="price" required dec />}
        {currency}
        {fx}
        {source}
        {!nominal && !action.sessionDate && (
          <Options
            title="Tipo"
            name="kind"
            options={[
              ['MARKET', 'Mercado'],
              ['NAV', 'Valor patrimonial (NAV)'],
            ]}
          />
        )}
        <Options
          title="Qualidade"
          name="quality"
          options={[
            ['CONFIRMED', 'Confirmada'],
            ['ESTIMATED', 'Estimativa'],
          ]}
        />
      </>
    )

  if (type === 'import')
    return (
      <>
        {acct}
        <AssetPicker
          title="Ativo padrão"
          name="assetId"
          value={defaultAsset}
          change={setDefaultAsset}
          required={false}
          empty="Identificar pelo ticker"
        />
        <Options
          title="Formato de origem"
          name="adapter"
          options={['MyProfit', 'Interactive Brokers', 'Binance', 'Coinbase', 'Bybit']}
          empty="Automático"
        />
        <label>
          Arquivo
          <input type="file" name="file" accept=".csv,.xlsx,.txt,.md,.json,.tsv" />
        </label>
        <label className="full">
          Ou cole uma tabela com cabeçalho
          <textarea name="content" rows={5} placeholder="at,type,ticker,quantity,price,currency,fee" />
        </label>
        <PtaxField policy={fxPolicy} change={setFxPolicy} />
        <details className="full">
          <summary>Mapeamento de colunas</summary>
          <div className="formGrid">
            {[
              'at',
              'type',
              'ticker',
              'quantity',
              'price',
              'currency',
              'fee',
              'fx',
              'gross',
              'externalId',
              'toQuantity',
              'toAssetId',
              'feeAssetId',
              'feePrice',
            ].map((key) => (
              <Field key={key} title={key} name={`map.${key}`} placeholder="Cabeçalho original" />
            ))}
          </div>
        </details>
      </>
    )
  const split = ['SPLIT', 'REVERSE_SPLIT', 'CORPORATE_ACTION'].includes(kind)
  const needsTo = kind === 'OPTION_EXERCISE'
  const priced = !split && !['TRANSFER', 'OPTION_EXPIRATION', 'STOCK_DIVIDEND'].includes(kind)
  const balance = byAccount.find((p) => p.assetId === action.assetId && p.accountId === action.accountId)
  return (
    <>
      <Options
        title="Operação"
        name="type"
        options={Object.entries(labels).filter(([type]) =>
          action.income
            ? ['DIVIDEND', 'INTEREST'].includes(type)
            : type !== 'SWAP' && type !== 'FX_CONVERSION',
        )}
        value={kind}
        change={setKind}
      />
      {when}
      {acct}
      {asset}
      <Field
        title={
          action.income
            ? 'Valor bruto recebido'
            : split
              ? 'Fator multiplicador'
              : kind === 'ADJUSTMENT'
                ? 'Quantidade com sinal'
                : 'Quantidade'
        }
        name="quantity"
        required
        dec
        signed={kind === 'ADJUSTMENT'}
        value={balance && action.adjustment ? new D(balance.quantity).neg().toString() : undefined}
      />
      {currency}
      {!nominal && ['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE', 'TAX'].includes(kind) && (
        <Options
          name="cashAssetId"
          title="Liquidar em caixa (opcional)"
          empty={liquidAssets.length ? 'Não movimentar caixa' : 'Sem caixa nesta moeda'}
          options={liquidAssets.map((a) => [a.id, a.name])}
        />
      )}
      {kind === 'TRANSFER' && (
        <Options title="Conta de destino" name="toAccountId" options={accountOptions} />
      )}
      {needsTo && (
        <>
          <AssetPicker
            title="Ativo recebido"
            name="toAssetId"
            value={toAsset}
            change={setToAsset}
            exclude={selected}
          />
          <Field title="Quantidade recebida" name="toQuantity" required dec />
        </>
      )}
      {action.income && (
        <small className="full">
          Use a data do crédito no extrato e o valor bruto total, não o valor por ação. Vincule o caixa
          somente se o recebimento ainda não estiver no saldo registrado.
        </small>
      )}
      {priced && !nominal && !action.income && (
        <>
          <Field title="Preço unitário" name="price" dec />
          <Field title="Ou valor bruto" name="gross" dec />
        </>
      )}
      {fx}
      <Field title="Taxa (em branco = zero)" name="fee" dec />
      <AssetPicker
        name="feeAssetId"
        title="Pagamento da taxa"
        value={feeAsset}
        required={false}
        empty="Moeda da operação"
        change={setFeeAsset}
      />
      {feeAsset && !nominalFee && <Field title="Cotação do ativo da taxa" name="feePrice" dec />}
      <Field title="ID externo" name="externalId" />
      <details className="full">
        <summary>Conferir com o extrato (opcional)</summary>
        <div className="formGrid">
          <Field title="Saldo após a operação" name="reportedQuantity" dec signed />
          <Field title={`Preço médio após a operação (${unit})`} name="reportedAverage" dec />
        </div>
        <small>Esses campos geram alertas em caso de divergência. Não alteram seu saldo.</small>
      </details>
      <label className="full">
        {kind === 'ADJUSTMENT' ? 'Justificativa do ajuste' : 'Observação'}
        <input name="note" required={kind === 'ADJUSTMENT'} />
      </label>
      {kind === 'ADJUSTMENT' && (
        <label className="full check">
          <input type="checkbox" required />
          Conferi o extrato e confirmo o ajuste no histórico.
        </label>
      )}
      <small className="full">
        Use vírgula ou ponto decimal, sem separador de milhar.{' '}
        {nominal
          ? 'O câmbio histórico só é necessário para calcular em outra moeda. Para trocar dólares por reais, use Trocar / Converter.'
          : 'Valores sem preço ou câmbio podem ficar pendentes de conciliação.'}
      </small>
    </>
  )
}
const importRoles = {
  assetId: 'Ativo da operação',
  toAssetId: 'Ativo de destino',
  feeAssetId: 'Ativo da taxa',
  cashAssetId: 'Caixa',
}
type Row = {
  line: number
  event?: EventInput
  duplicate?: boolean
  error?: string
  assetIssue?: { symbol: string; field: keyof typeof importRoles }
}
type ImportPreview = { rows: Row[]; fxToken?: string }
type ImportPayload = Record<string, unknown> & {
  assetOverrides?: Record<number, Partial<Record<keyof typeof importRoles, string>>>
}
async function payload(form: HTMLFormElement) {
  const input = new FormData(form)
  const body: ImportPayload = {}
  const mapping: Record<string, string> = {}
  for (const [name, raw] of input) {
    if (typeof raw !== 'string' || !raw) continue
    if (name.startsWith('map.')) {
      mapping[name.slice(4)] = raw
      continue
    }
    if (
      [
        'quantity',
        'price',
        'gross',
        'fee',
        'feePrice',
        'toQuantity',
        'fx',
        'value',
        'reportedQuantity',
        'reportedAverage',
      ].includes(name)
    )
      body[name] = raw.trim().replace(',', '.')
    else if (name === 'at') body[name] = new Date(raw).toISOString()
    else if (name === 'isin') body.identifiers = { ISIN: raw }
    else if (name === 'cashAssetId') body.metadata = { cashAssetId: raw }
    else body[name] = raw
  }
  if (Object.keys(mapping).length) body.mapping = mapping
  const file = input.get('file')
  if (file instanceof File) {
    if (file.size) {
      if (body.content) throw new Error('Selecione o arquivo ou cole uma tabela, não os dois.')
      const xlsx = file.name.toLowerCase().endsWith('.xlsx')
      if (file.size > (xlsx ? 4500000 : 6000000))
        throw new Error('Limite de 4,5 MB para XLSX e 6 MB para texto.')
      body.filename = file.name
      body.content = xlsx
        ? await new Promise<string>((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result).split(',')[1])
            reader.onerror = () => reject(new Error('Falha ao ler a planilha.'))
            reader.readAsDataURL(file)
          })
        : await file.text()
    } else body.filename = 'tabela.txt'
    if (!body.content) throw new Error('Selecione um arquivo ou cole seu histórico.')
  }
  return body
}
export function Dialogs({ action, close }: { action: Action; close: () => void }) {
  const { open, save, logout, email, accounts, account, assets, asset, events } = usePortfolio()
  const { type } = action
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<ImportPreview & { data: ImportPayload }>()
  const [matching, setMatching] = useState<Row>()
  const [matchId, setMatchId] = useState('')
  const [dialogMode, setDialogMode] = useState<'manual' | 'exchange' | 'catalog'>(
    type === 'asset' ? 'catalog' : 'manual',
  )
  const auth = type === 'login' || type === 'register'
  const missing =
    ['event', 'import'].includes(type) && !accounts.length
      ? 'account'
      : type === 'holding' && assets.length < 2
        ? 'asset'
        : undefined
  const valid = preview?.rows.filter((r) => r.event && !r.error && !r.duplicate).length
  async function loadPreview(data: ImportPayload) {
    const result = await request<ImportPreview>('imports/preview', data)
    setPreview({ ...result, data })
  }
  async function resolveImport(row: Row, id: string) {
    if (!preview || !row.assetIssue || !id) return
    const previous = preview.data.assetOverrides ?? {}
    setBusy(true)
    setError('')
    try {
      await loadPreview({
        ...preview.data,
        assetOverrides: {
          ...previous,
          [row.line]: { ...previous[row.line], [row.assetIssue.field]: id },
        },
      })
      setMatching(undefined)
      setMatchId('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao identificar o ativo.')
    } finally {
      setBusy(false)
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const form = e.currentTarget
    setBusy(true)
    setError('')
    try {
      if (type === 'profile') return await logout()
      const data = preview?.data ?? (await payload(form))
      if (type === 'price' && action.sessionDate) {
        data.closeConfirmation = {
          assetId: action.assetId,
          date: action.sessionDate,
          confirmed: data.confirmClose === 'on',
        }
        delete data.confirmClose
      }
      if (type === 'import' && !preview) {
        await loadPreview(data)
      } else await save(paths[type], preview?.fxToken ? { ...data, fxToken: preview.fxToken } : data)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível salvar.')
    } finally {
      setBusy(false)
    }
  }
  if (type === 'correct') {
    const event = events.find((row) => row.id === action.id)
    return (
      <Modal title={titles.correct} close={close} wide>
        {event ? <Correction event={event} close={close} /> : <p>Operação não encontrada.</p>}
      </Modal>
    )
  }
  let fields: ReactNode
  switch (type) {
    case 'login':
    case 'register':
      fields = (
        <>
          <p className="full muted">Sua carteira é privada e não inclui os dados da demonstração.</p>
          <label className="full">
            E-mail
            <input name="email" type="email" autoComplete="email" required />
          </label>
          <label className="full">
            Senha
            <input
              name="password"
              type="password"
              minLength={10}
              maxLength={256}
              placeholder="Mínimo de 10 caracteres"
              autoComplete={type === 'login' ? 'current-password' : 'new-password'}
              required
            />
          </label>
        </>
      )
      break
    case 'profile':
      fields = (
        <>
          <strong className="full">{email}</strong>
          <a className="btn full" href="/api/export" download>
            <Download size={16} />
            Exportar todos os dados
          </a>
        </>
      )
      break
    case 'account':
      fields = (
        <>
          <Field name="broker" title="Corretora ou instituição" required />
          <Field name="name" title="Nome da conta" required />
        </>
      )
      break
    case 'rename-account':
      fields = (
        <>
          <input type="hidden" name="id" value={action.accountId} />
          <label className="full">
            Novo nome da conta
            <input name="name" defaultValue={account(action.accountId)?.name} maxLength={160} required />
          </label>
        </>
      )
      break
    case 'asset':
      fields = (
        <>
          <Field name="ticker" title="Ticker" required />
          <Field name="name" title="Nome" required />
          <Options title="Classe" name="kind" options={kinds} />
          <Field name="market" title="Mercado" required />
          <Field name="currency" title="Moeda de negociação" required value="USD" />
          <Field name="isin" title="ISIN (opcional)" />
        </>
      )
      break
    case 'reverse':
      fields = (
        <>
          <p className="full">
            O lançamento original permanecerá na auditoria, mas deixará de compor os cálculos.
          </p>
          <input type="hidden" name="id" value={action.id} />
          <label className="full">
            Motivo
            <textarea name="reason" required />
          </label>
        </>
      )
      break
    default:
      fields = <TradingFields action={action} />
  }
  return (
    <Modal
      title={action.income ? 'Registrar provento' : titles[type]}
      close={close}
      wide={['import', 'event', 'ptax-backfill'].includes(type) || dialogMode === 'catalog'}
    >
      {((type === 'event' && !action.adjustment && !action.income) || type === 'asset') && !missing && (
        <fieldset
          className="switch dialogSwitch"
          aria-label={type === 'asset' ? 'Origem do cadastro' : 'Modo da operação'}
        >
          <button
            type="button"
            aria-pressed={dialogMode === 'manual'}
            disabled={busy}
            onClick={() => setDialogMode('manual')}
          >
            {type === 'asset' ? 'Cadastro manual' : 'Lançamento simples'}
          </button>
          <button
            type="button"
            aria-pressed={dialogMode !== 'manual'}
            disabled={busy}
            onClick={() => setDialogMode(type === 'asset' ? 'catalog' : 'exchange')}
          >
            {type === 'asset' ? 'Buscar no catálogo' : 'Trocar / Converter'}
          </button>
        </fieldset>
      )}
      {missing ? (
        <div className="stack">
          <p>
            Antes de continuar, cadastre{' '}
            {missing === 'account'
              ? 'uma conta'
              : type === 'holding'
                ? 'o fundo e o ativo subjacente'
                : 'um ativo'}
            .
          </p>
          <button className="btn primary" type="button" onClick={() => open(missing)}>
            {titles[missing]}
          </button>
        </div>
      ) : dialogMode === 'catalog' ? (
        <CatalogSearch onChoose={close} />
      ) : dialogMode === 'exchange' ? (
        <Exchange action={action} close={close} />
      ) : type === 'ptax-backfill' ? (
        <PtaxBackfill close={close} />
      ) : (
        <form onSubmit={submit}>
          <fieldset disabled={busy || !!preview} className={preview ? 'collapsed' : 'formGrid'}>
            {fields}
          </fieldset>
          {preview && (
            <>
              <p className="hint">
                {valid} nova(s) de {preview.rows.length}. Duplicatas não serão importadas.
              </p>
              <div className="scroll preview">
                <table>
                  <thead>
                    <tr>
                      <th>Linha</th>
                      <th>Evento</th>
                      <th>Ativo</th>
                      <th>Quantidade</th>
                      <th>Preço</th>
                      <th>Bruto</th>
                      <th>Taxa</th>
                      <th>Destino</th>
                      <th>Câmbio</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row) => {
                      const { line, event, error, duplicate, assetIssue } = row
                      const reference = readPtax(event?.metadata?.fxReference)
                      return (
                        <tr key={line}>
                          <td>{line}</td>
                          <td>{event ? `${date(event.at)} · ${labels[event.type]}` : '—'}</td>
                          <td>{asset(event?.assetId)?.ticker}</td>
                          <td>{format(event?.quantity)}</td>
                          <td>
                            {format(event?.price)} {event?.currency}
                          </td>
                          <td>{format(event?.gross)}</td>
                          <td>
                            {event &&
                              `${format(event.fee ?? '0')} ${asset(event.feeAssetId)?.ticker ?? event.currency}`}
                          </td>
                          <td>
                            {event?.toAssetId
                              ? `${format(event.toQuantity)} ${asset(event.toAssetId)?.ticker}`
                              : '—'}
                          </td>
                          <td>
                            {format(event?.fx)}
                            {reference ? (
                              <>
                                <br />
                                <small>
                                  <PtaxProvenance reference={reference} />
                                </small>
                              </>
                            ) : (
                              event?.fx && <small> · Informado</small>
                            )}
                          </td>
                          <td className={error ? 'negative' : duplicate ? 'warn' : 'positive'}>
                            {error ?? (duplicate ? 'Repetida' : 'Válida')}
                            {assetIssue && (
                              <>
                                <br />
                                <button
                                  type="button"
                                  className="link"
                                  disabled={busy}
                                  onClick={() => {
                                    setMatching(row)
                                    setMatchId('')
                                  }}
                                >
                                  Identificar ativo na linha {line}
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {matching?.assetIssue && (
                <section className="catalogPanel stack" aria-label="Identificar ativo importado">
                  <h2>
                    Linha {matching.line} · {matching.assetIssue.symbol || 'Ativo não informado'}
                  </h2>
                  <AssetPicker
                    key={`${matching.line}-${matching.assetIssue.field}`}
                    title={importRoles[matching.assetIssue.field]}
                    name="resolvedAsset"
                    value={matchId}
                    change={setMatchId}
                    required={false}
                    initialQuery={matching.assetIssue.symbol}
                  />
                  <div className="actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => setMatching(undefined)}
                    >
                      Cancelar identificação
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy || !matchId}
                      onClick={() => resolveImport(matching, matchId)}
                    >
                      Aplicar à linha
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
          {error && (
            <p className="negative formError" role="alert">
              {error}
            </p>
          )}
          <div className="formEnd">
            {auth ? (
              <button
                type="button"
                className="link"
                onClick={() => open(type === 'login' ? 'register' : 'login')}
              >
                {type === 'login' ? 'Criar minha conta' : 'Já tenho conta'}
              </button>
            ) : (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setMatching(undefined)
                  if (preview) setPreview(undefined)
                  else close()
                }}
              >
                {preview ? 'Voltar' : 'Cancelar'}
              </button>
            )}
            <button
              type="submit"
              disabled={busy || !!(preview && (!valid || preview.rows.some((r) => r.error)))}
              className="btn primary"
            >
              {type === 'profile' && <LogOut size={15} />}
              {busy
                ? 'Processando…'
                : type === 'login'
                  ? 'Entrar'
                  : type === 'register'
                    ? 'Criar conta'
                    : type === 'import'
                      ? preview
                        ? 'Confirmar importação'
                        : 'Visualizar prévia'
                      : type === 'profile'
                        ? 'Sair'
                        : type === 'reverse'
                          ? 'Confirmar estorno'
                          : 'Salvar'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}
