import { parse } from 'csv-parse/sync'
import { Decimal } from 'decimal.js'
import { z } from 'zod'
import {
  asDate,
  brazilianDate,
  CatalogSourceError,
  download,
  json,
  type SourceContext,
  unzipEntry,
} from './catalog-download.ts'
import { type Candidate, type CatalogBatch, orderCandidates } from './catalog-model.ts'

const stnSource = 'Tesouro Transparente · Estoque do Tesouro Direto'
const stnUrl =
  'https://www.tesourotransparente.gov.br/ckan/dataset/4d4dac3b-96d2-4011-92c9-ddf7d8392622/resource/650cdc18-0513-4bb1-9222-003ad1c11ac7/download/estoquetesourodireto.csv'
const mspdSource = 'U.S. Treasury Fiscal Data · MSPD Marketable Securities'
const mspdUrl =
  'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/debt/mspd/mspd_table_3_market'
const cvmSource = 'CVM · Oferta de Distribuição (séries registradas)'
const reportsSource = 'CVM · Informe Mensal de CRI/CRA'
const cvmUrl = 'https://dados.cvm.gov.br/dados/OFERTA/DISTRIB/DADOS/oferta_distribuicao.zip'

const csvOptions = {
  bom: true,
  columns: true,
  delimiter: ';',
  skip_empty_lines: true,
  max_record_size: 50000,
} as const
const positiveScore = (value: string) => /^\d+(?:\.\d+)?$/.test(value) && new Decimal(value).gt(0)

type BrazilTreasuryRow = Record<
  'Tipo Titulo' | 'Vencimento do Titulo' | 'Mes Estoque' | 'Valor Estoque',
  string
>
function monthEnd(month: string) {
  const match = /^(\d{2})\/(\d{4})$/.exec(month)
  if (!match) throw new CatalogSourceError('MES_STN_INVALIDO')
  const [, m, year] = match
  const firstDay = new Date(`${year}-${m}-01T00:00:00.000Z`)
  firstDay.setUTCMonth(firstDay.getUTCMonth() + 1, 0)
  return firstDay.toISOString().slice(0, 10)
}

export function brazilTreasuries(text: string, today: string): Candidate[] {
  const rows = parse(text, csvOptions) as BrazilTreasuryRow[]
  if (!rows[0]?.['Mes Estoque']) throw new CatalogSourceError('STN_INVALIDO')
  const monthly = rows.map((row) => ({ row, date: monthEnd(row['Mes Estoque']) }))
  const latest = monthly.reduce(
    (current, { date }) => (date > current && date <= today ? date : current),
    '',
  )
  return monthly.flatMap(({ date, row }): Candidate[] => {
    const type = row['Tipo Titulo'].trim()
    const expiry = brazilianDate(row['Vencimento do Titulo'])
    const score = row['Valor Estoque'].replace(',', '.')
    if (date !== latest || expiry <= today || !type || !positiveScore(score)) return []
    const label = `${type} · ${expiry}`
    const title = type
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
    return [
      {
        id: `stn:${title}:${expiry}`,
        ticker: `TD ${type.replace(/^Tesouro /, '').slice(0, 24)} ${expiry.slice(0, 4)}`,
        name: label,
        kind: 'Título público',
        currency: 'BRL',
        market: 'Tesouro Direto',
        identifiers: { tesouroDireto: label, maturity: expiry },
        source: stnSource,
        score,
        priority: 0,
        referenceDate: date,
      },
    ]
  })
}

const mspdPage = z.object({
  data: z.array(
    z.object({
      record_date: z.iso.date(),
      security_class1_desc: z.string(),
      security_class2_desc: z.string(),
      maturity_date: z.string(),
      outstanding_amt: z.string().nullable(),
    }),
  ),
  meta: z.object({ 'total-pages': z.string().regex(/^\d+$/) }),
})

async function usTreasuries(ctx: SourceContext, today: string) {
  const latestUrl = new URL(mspdUrl)
  latestUrl.search = new URLSearchParams({
    sort: '-record_date',
    filter: `record_date:lte:${today}`,
    'page[size]': '1',
  }).toString()
  const latest = mspdPage.parse(await json(ctx, latestUrl)).data[0]?.record_date
  if (!latest) throw new CatalogSourceError('MSPD_SEM_REFERENCIA')
  const candidates: Candidate[] = []
  const fullUrl = new URL(mspdUrl)
  for (let page = 1; page <= 4; page++) {
    fullUrl.search = new URLSearchParams({
      filter: `record_date:eq:${latest}`,
      'page[size]': '1000',
      'page[number]': String(page),
    }).toString()
    const rows = mspdPage.parse(await json(ctx, fullUrl))
    for (const row of rows.data) {
      const cusip = row.security_class2_desc
      const maturity = row.maturity_date
      const amount = row.outstanding_amt
      if (
        !/^\d{3}[A-Z0-9]{6}$/.test(cusip) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(maturity) ||
        maturity <= today ||
        !amount ||
        !positiveScore(amount) ||
        row.record_date !== latest
      )
        continue
      candidates.push({
        id: `ust:${cusip}`,
        ticker: cusip,
        name: `U.S. Treasury ${row.security_class1_desc} · ${maturity}`,
        kind: 'Título público',
        currency: 'USD',
        market: 'U.S. Treasury',
        identifiers: { cusip, maturity },
        source: mspdSource,
        score: new Decimal(amount).mul(1_000_000).toFixed(),
        priority: 1,
        referenceDate: latest,
      })
    }
    if (String(page) === rows.meta['total-pages']) return { latest, candidates }
  }
  throw new CatalogSourceError('MSPD_PAGINACAO_INCOMPLETA')
}

export async function treasuryCatalog(ctx: SourceContext): Promise<CatalogBatch[]> {
  const today = asDate(ctx.now, 'America/Sao_Paulo')
  const [br, us] = await Promise.all([download(ctx, stnUrl), usTreasuries(ctx, today)])
  const brazil = brazilTreasuries(br.toString(), today)
  if (!brazil.length || us.candidates.length < 200) throw new CatalogSourceError('TESOURO_INCOMPLETO')
  return [
    {
      kind: 'Título público',
      market: 'Brasil (Tesouro Direto), seguido de Estados Unidos',
      source: `${stnSource} + ${mspdSource}`,
      metric:
        'Saldo nominal agregado em estoque (BRL) ou outstanding (USD), sem comparação entre moedas',
      window:
        'Última competência publicada por fonte; somente vencimentos futuros; prioridade Brasil, EUA completam o top 200',
      tieBreak: 'Identificador estável em ordem ASCII dentro de cada mercado',
      referenceDate: us.latest,
      candidates: [...brazil, ...us.candidates],
    },
  ]
}

type CvmRow = Record<
  | 'Data_Registro_Oferta'
  | 'Data_Vencimento'
  | 'Tipo_Ativo'
  | 'Modalidade_Registro'
  | 'CNPJ_Emissor'
  | 'Emissao'
  | 'Serie'
  | 'Nome_Emissor'
  | 'Valor_Total'
  | 'Numero_Registro_Oferta',
  string
>
const instrumentTypes: Record<string, string> = {
  'DEBÊNTURES SIMPLES': 'Debênture',
  'DEBÊNTURES CONVERSÍVEIS': 'Debênture conversível',
}

export function cvmInstruments(text: string, today: string): Candidate[] {
  // A série legada usa aspas literais em vários nomes. Não aceitar registros com
  // quantidade de campos diferente do leiaute evita deslocar datas ou valores.
  const rows = parse(text, { ...csvOptions, quote: false, skip_records_with_error: true }) as CvmRow[]
  if (!rows[0]?.Numero_Registro_Oferta) throw new CatalogSourceError('CVM_INVALIDO')
  return rows.flatMap((row): Candidate[] => {
    const type = instrumentTypes[row.Tipo_Ativo]
    const ticker = row.Numero_Registro_Oferta.trim()
    const issuer = row.CNPJ_Emissor.replace(/\D/g, '')
    const expiry = row.Data_Vencimento
    const registered = row.Data_Registro_Oferta
    const { Emissao: issue, Serie: series, Valor_Total: score, Nome_Emissor: name } = row
    if (
      !type ||
      row.Modalidade_Registro !== 'Concedido' ||
      issuer.length !== 14 ||
      !ticker ||
      !issue ||
      !series ||
      !name ||
      !/^\d{4}-\d{2}-\d{2}$/.test(expiry) ||
      expiry <= today ||
      !/^\d{4}-\d{2}-\d{2}$/.test(registered) ||
      registered > today ||
      !positiveScore(score)
    )
      return []
    return [
      {
        id: `cvm:${issuer}:${type}:${issue}:${series}`,
        ticker,
        name: `${type} · ${name} · ${issue}/${series}`.slice(0, 160),
        kind: 'Renda fixa',
        currency: 'BRL',
        market: 'Brasil · CVM',
        identifiers: { cvmOffer: ticker, issuerCnpj: issuer, maturity: expiry },
        source: cvmSource,
        score,
        referenceDate: today,
      },
    ]
  })
}

type CertificateRow = Record<
  | 'Data_Referencia'
  | 'Data_Vencimento'
  | 'Codigo_CETIP'
  | 'Codigo_ISIN'
  | 'Valor_Certificados'
  | 'Numero_Serie'
  | 'Versao'
  | 'Codigo_Identificacao_Certificado',
  string
>

export function cvmCertificates(text: string, kind: 'CRI' | 'CRA', month: string, today: string) {
  const rows = parse(text, {
    ...csvOptions,
    quote: false,
    skip_records_with_error: true,
  }) as CertificateRow[]
  if (!rows[0]?.Data_Referencia) throw new CatalogSourceError('CVM_INFORME_INVALIDO')
  const latest = new Map<string, CertificateRow>()
  for (const row of rows) {
    const isin = row.Codigo_ISIN.trim().toUpperCase()
    const date = row.Data_Referencia
    if (!/^BR[A-Z0-9]{10}$/.test(isin) || !date.startsWith(month) || !/^\d+$/.test(row.Versao)) continue
    const prior = latest.get(isin)
    if (
      !prior ||
      date > prior.Data_Referencia ||
      (date === prior.Data_Referencia && BigInt(row.Versao) > BigInt(prior.Versao))
    )
      latest.set(isin, row)
  }
  return [...latest.entries()].flatMap(([isin, row]): Candidate[] => {
    const expiry = row.Data_Vencimento
    const score = row.Valor_Certificados
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || expiry <= today || !positiveScore(score)) return []
    const ticker = row.Codigo_CETIP.trim() || isin
    const type = kind === 'CRI' ? 'Recebíveis imobiliários' : 'Recebíveis do agronegócio'
    return [
      {
        id: `cvm:isin:${isin}`,
        ticker,
        name: `${kind} · ${type} · ${ticker} · série ${row.Numero_Serie}`.slice(0, 160),
        kind: 'Renda fixa',
        currency: 'BRL',
        market: 'Brasil · CVM',
        identifiers: {
          isin,
          maturity: expiry,
          ...(row.Codigo_CETIP && { cetip: ticker }),
          ...(row.Codigo_Identificacao_Certificado && {
            cvmCertificate: row.Codigo_Identificacao_Certificado,
          }),
        },
        source: reportsSource,
        score,
        priority: 1,
        referenceDate: row.Data_Referencia,
      },
    ]
  })
}

async function certificateMonth(ctx: SourceContext, type: 'CRI' | 'CRA', month: string, today: string) {
  const year = month.slice(0, 4)
  const key = type.toLowerCase()
  const stem = `https://dados.cvm.gov.br/dados/SECURIT/DOC/INF_MENSAL_${type}/DADOS`
  const zip = await download(ctx, `${stem}/inf_mensal_${key}_${year}.zip`)
  const entry = unzipEntry(zip, `inf_mensal_${key}_classe_${year}.csv`)
  if (!entry) throw new CatalogSourceError('CVM_INFORME_SEM_ARQUIVO')
  return cvmCertificates(new TextDecoder('latin1').decode(entry), type, month, today)
}

export async function creditCatalog(ctx: SourceContext): Promise<CatalogBatch[]> {
  const today = asDate(ctx.now, 'America/Sao_Paulo')
  const closing = new Date(`${today.slice(0, 7)}-01T00:00:00Z`)
  closing.setUTCMonth(closing.getUTCMonth() - 2)
  const referenceDate = closing.toISOString().slice(0, 10)
  const month = referenceDate.slice(0, 7)
  const [zip, cri, cra] = await Promise.all([
    download(ctx, cvmUrl),
    certificateMonth(ctx, 'CRI', month, today),
    certificateMonth(ctx, 'CRA', month, today),
  ])
  const entry = unzipEntry(zip, 'oferta_distribuicao.csv')
  if (!entry) throw new CatalogSourceError('CVM_SEM_ARQUIVO')
  const debt = cvmInstruments(new TextDecoder('latin1').decode(entry), today)
  if (!debt.length || cri.length < 200 || cra.length < 100)
    throw new CatalogSourceError('CVM_INCOMPLETO')
  // Alocação fixa para debêntures: a métrica de oferta primária não é
  // comparável ao valor em estoque dos certificados.
  const reserved = orderCandidates(debt).slice(0, 40)
  return [
    {
      kind: 'Renda fixa',
      market: 'Brasil · debêntures registradas, CRI e CRA',
      source: `${cvmSource} + ${reportsSource}`,
      metric:
        'Até 40 debêntures por valor primário registrado; demais vagas por valor em estoque de CRI/CRA (BRL)',
      window:
        'Debêntures: último cadastro; CRI/CRA: competência de dois meses antes da coleta, última versão da série',
      tieBreak: 'Identificador estável em ordem ASCII',
      referenceDate,
      candidates: [...reserved, ...cri, ...cra],
    },
  ]
}
