// Isolated production UI + in-memory PostgreSQL. Never use the operator's portfolio.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { createApi } from '../apps/api/src/api.ts'
import { refreshCatalogQuotes } from '../apps/api/src/catalog-quotes.ts'
import { publishCatalog } from '../apps/api/src/catalog-refresh.ts'
import { openDatabase } from '../apps/api/src/db.ts'

const origin = 'http://127.0.0.1:3011'
const db = await openDatabase()
const referenceDate = '2026-06-26'
const kind = 'Stablecoin'
const source = 'Fixture sintética'
await publishCatalog(
  db,
  [
    {
      kind,
      source,
      referenceDate,
      market: 'Redes de teste',
      metric: 'Pontuação sintética',
      window: 'Dia da fixture',
      tieBreak: 'ID',
      shortfall: { status: 'SMALL_UNIVERSE', reason: 'Duas redes sintéticas' },
      candidates: ['A', 'B'].map((network, index) => ({
        id: `coingecko:fixture-usdc-${network.toLowerCase()}`,
        ticker: 'USDC',
        name: `USD Coin (fixture ${network})`,
        kind,
        currency: 'USD',
        market: `Rede sintética ${network}`,
        identifiers: { coingecko: `fixture-usdc-${network.toLowerCase()}` },
        source,
        score: index === 0 ? '100' : '90',
        referenceDate,
      })),
    },
  ],
  `${referenceDate}T18:00:00Z`,
)
assert.equal(
  await refreshCatalogQuotes(db.query, {
    fetch: async () =>
      Response.json({
        'fixture-usdc-a': {
          usd: 1.02,
          brl: 5.25,
          last_updated_at: Math.floor(Date.now() / 1000) - 60,
        },
      }),
  }),
  1,
)
const api = await createApi(db, {
  origin,
  quoteFetch: async () => new Response(null, { status: 503 }),
  historyFetch: async (request) => {
    const url = new URL(String(request))
    if (url.pathname.endsWith('/fixture-usdc-a/market_chart')) {
      const midnight = Date.parse(new Date(Date.now() - 40 * 60_000).toISOString().slice(0, 10))
      return Response.json({ prices: [[midnight, '1.0123456789']] })
    }
    const months = Array.from({ length: 13 }, (_, i) => ({ year: i ? 2025 : 2024, month: i || 12 }))
    if (url.hostname === 'sistemaswebb3-listados.b3.com.br') {
      const { index } = JSON.parse(Buffer.from(url.pathname.split('/').at(-1), 'base64').toString())
      const prices = {
        IBOVESPA: [100, 103, 107, 105, 112, 114, 116, 114, 120, 113, 111, 119, 118],
        IDIV: [100, 101, 99, 103, 99, 107, 106, 111, 103, 109, 110, 115, 119],
        IFIX: [100, 99, 96, 94, 91, 93, 97, 95, 95, 96, 93, 94, 92],
      }
      return Response.json(months.map((d, i) => ({ ...d, indexClosingRate: prices[index][i] })))
    }
    if (url.hostname === 'api.bcb.gov.br')
      return Response.json(
        months.map((d) => ({
          data: `01/${String(d.month).padStart(2, '0')}/${d.year}`,
          valor: url.pathname.includes('433') ? '0.35' : '0.96',
        })),
      )
    return new Response(null, { status: 503 })
  },
  ptax: {
    side: 'sell',
    now: () => new Date('2026-06-27T18:00:00Z'),
    fetch: async (request) => {
      const url = new URL(String(request))
      assert.equal(url.origin, 'https://olinda.bcb.gov.br')
      const day = (key) => {
        const [m, d, y] = url.searchParams.get(key).replaceAll("'", '').split('-')
        return [y, m, d].join('-')
      }
      const from = day('@dataInicial')
      const to = day('@dataFinalCotacao')
      const rates = Array.from({ length: 13 }, (_, i) => ({
        date: i ? `2025-${String(i).padStart(2, '0')}-24` : '2024-12-30',
        buy: 4.99,
        sell: i === 12 ? 6 : 5,
      }))
      rates.push({ date: '2025-03-12', buy: 4.99, sell: 5 })
      rates.push({ date: '2026-06-26', buy: 5.12345, sell: 5.12399 })
      return Response.json({
        value: rates
          .filter(({ date }) => date >= from && date <= to)
          .map(({ date, buy, sell }) => ({
            cotacaoCompra: buy,
            cotacaoVenda: sell,
            dataHoraCotacao: `${date} 13:07:00.123456`,
            tipoBoletim: 'Fechamento',
          })),
      })
    },
  },
})
let web, browser
try {
  await api.listen({ host: '127.0.0.1', port: 4000 })
  web = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3011'],
    {
      cwd: new URL('../apps/web/', import.meta.url),
      stdio: 'inherit',
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
    },
  )
  for (let tries = 0; tries < 100; tries++) {
    if (web.exitCode !== null) throw Error('Falha na inicialização do Next')
    if ((await fetch(`${origin}/api/health`).catch(() => null))?.ok) break
    await wait(100)
  }
  assert.equal(web.exitCode, null)
  browser = await chromium.launch()
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    locale: 'pt-BR',
    timezoneId: 'America/Belem',
  })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(15000)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const fill = (name, value) => page.locator(`dialog [name="${name}"]`).fill(value)
  const select = (name, value) => page.locator(`dialog select[name="${name}"]`).selectOption(value)
  const portfolio = async () => {
    const response = await page.request.get(`${origin}/api/state`)
    assert.ok(response.ok())
    return response.json()
  }
  const submit = async () => {
    await page.locator('dialog button[type="submit"]').click()
    await page.locator('dialog').waitFor({ state: 'hidden' })
  }
  await page.goto(origin)
  await page.getByText('DEMO-AC1', { exact: true }).first().waitFor()
  assert.equal(await page.getByRole('button', { name: 'Atualizar cotações' }).count(), 0)
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.evaluate(() => document.fonts.ready)
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      `Excesso horizontal em ${width}px`,
    )
    if (process.env.PREVIEW_DIR)
      await page.screenshot({ path: `${process.env.PREVIEW_DIR}/vertice-${width}.png`, fullPage: true })
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  assert.equal(await page.getByLabel('Cenário de exposição').count(), 0)
  await page.getByLabel('Carteira de exemplo').selectOption('diversificada')
  await page.getByText('DEMO-CR1', { exact: true }).first().waitFor()
  await click('Tema claro')
  await click('Tema escuro')
  await click('Entrar')
  await page.locator('dialog').getByText('Criar minha conta').click()
  await fill('email', `${randomUUID()}@example.com`)
  await fill('password', randomUUID())
  await submit()
  await click('Cadastrar conta')
  await fill('broker', 'Teste integrado')
  await fill('name', 'Teste')
  await submit()
  await click('Cadastrar ativo')
  await page.getByRole('dialog').getByRole('searchbox', { name: 'Pesquisar no catálogo' }).waitFor()
  await click('Cadastro manual')
  await fill('ticker', 'TEST')
  await fill('name', 'Ativo de teste')
  await fill('market', 'Teste')
  await submit()
  await click('Registrar operação')
  await fill('quantity', '2')
  await fill('price', '100')
  await fill('fx', '5')
  await fill('at', '2025-01-01T12:00')
  await submit()
  await page.getByRole('link', { name: 'Carteira', exact: true }).click()
  await page.locator('.positionsCard').getByRole('cell', { name: 'US$ 200,00', exact: true }).waitFor()
  await click('Por conta')
  await page.getByRole('columnheader', { name: 'Corretora' }).waitFor()
  await page.getByRole('columnheader', { name: 'Cotação atual' }).waitFor()
  const brokerCell = page.getByRole('row').filter({ hasText: 'Ativo de teste' }).getByRole('cell').nth(1)
  assert.equal(await brokerCell.innerText(), 'Teste integrado\nConta: Teste')
  await page.getByRole('link', { name: 'Conciliação' }).click()
  const valuationIssue = page.locator('.issue').filter({ hasText: 'Posição sem cotação de mercado' })
  await valuationIssue.getByText(/Avaliação pendente em USD/).waitFor()
  assert.equal(await page.getByText('Taxas não informadas', { exact: true }).count(), 0)
  await valuationIssue.getByRole('button', { name: 'Informar cotação' }).click()
  await page.getByRole('dialog', { name: 'Registrar cotação' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: 'Visão geral' }).click()
  const content = 'at,type,ticker,quantity,price,fee,fx,externalId\n2025-01-02,SELL,TEST,1,120,0,5,t2'
  await click('Importar')
  await fill('content', content)
  await click('Visualizar prévia')
  await page.getByText('Válida', { exact: true }).waitFor()
  await submit()
  await page
    .locator('.stats .stat')
    .getByText('US$ 20,00', { exact: true })
    .filter({ visible: true })
    .first()
    .waitFor()
  await click('Importar')
  await fill('content', content)
  await click('Visualizar prévia')
  await page.getByText('Repetida', { exact: true }).waitFor()
  assert.ok(await page.locator('dialog button[type="submit"]').isDisabled())
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: 'Dados de mercado' }).click()
  await click('Cotação')
  await fill('price', '130')
  await fill('fx', '5')
  await fill('source', 'Fixture de teste')
  await submit()
  await page.getByRole('link', { name: 'Visão geral' }).click()
  await page
    .locator('.stats .stat')
    .getByText('US$ 50,00', { exact: true })
    .filter({ visible: true })
    .waitFor()
  await page.getByRole('cell', { name: 'US$ 130,0000', exact: true }).waitFor()
  // Compra de duas unidades por 100, venda de uma por 120, última cotação 130.
  const changeCards = page.locator('.stats .stat > small .change')
  const changes = page.locator('.positionsCard .positionChange .change')
  assert.deepEqual(await changeCards.allTextContents(), ['+25,00%', '+30,00%'])
  assert.deepEqual(await changes.allTextContents(), ['+30,00%', '+25,00%'])
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.ok(
      await page
        .locator('.positionsPreview .scroll')
        .evaluate((frame) => frame.scrollWidth <= frame.clientWidth),
      `Tabela de posições excede o quadro em ${width}px`,
    )
    if (process.env.PREVIEW_DIR)
      await page.screenshot({
        path: `${process.env.PREVIEW_DIR}/resultado-${width}.png`,
        fullPage: true,
      })
    await click('Como calculamos: Resultado acumulado')
    const calculation = page.locator('.resultPopover:popover-open')
    await calculation.getByText('Entradas brutas', { exact: true }).waitFor()
    assert.ok(await calculation.evaluate((p) => p.scrollWidth <= p.clientWidth))
    await page.keyboard.press('Escape')
    await click('Como calculamos: Resultados das posições')
    await calculation.getByText(/Nas transferências/).waitFor()
    await page.keyboard.press('Escape')
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await click('BRL')
  await page
    .locator('.stats .stat')
    .getByText('R$ 250,00', { exact: true })
    .filter({ visible: true })
    .waitFor()
  await page.getByRole('cell', { name: 'R$ 650,0000', exact: true }).waitFor()
  assert.deepEqual(await changes.allTextContents(), ['+30,00%', '+25,00%'])
  await page.getByRole('link', { name: 'Carteira', exact: true }).click()
  await click('Por conta')
  assert.deepEqual(await changes.allTextContents(), ['+30,00%', '+25,00%'])
  await page.getByRole('link', { name: 'Negociações' }).click()
  await page.getByText('Estornar', { exact: true }).first().click()
  await fill('reason', 'Teste de reversão')
  await submit()
  await page.getByText('Estornar', { exact: true }).waitFor()

  await page.setViewportSize({ width: 390, height: 844 })
  await click('Abrir menu')
  await page.getByRole('link', { name: 'Cadastros' }).click()
  const beforeRename = await portfolio()
  await click('Renomear conta Teste · Teste integrado')
  assert.equal(await page.locator('dialog [name="name"]').inputValue(), 'Teste')
  await fill('name', 'Conta renomeada de teste')
  await submit()
  await page.getByRole('cell', { name: 'Conta renomeada de teste', exact: true }).waitFor()
  const afterRename = await portfolio()
  assert.equal(afterRename.accounts[0].id, beforeRename.accounts[0].id)
  assert.deepEqual(afterRename.events, beforeRename.events)
  assert.deepEqual(afterRename.report.positions, beforeRename.report.positions)
  await page.getByText('Cobertura e fontes por classe', { exact: true }).click()
  await page.getByRole('cell', { name: 'Stablecoin', exact: true }).waitFor()
  await page.getByText('Cobertura e fontes por classe', { exact: true }).click()
  await page.getByRole('searchbox', { name: 'Pesquisar no catálogo' }).fill('fixture-usdc-a')
  await page.getByRole('button', { name: /USDC · USD Coin \(fixture A\)/ }).click()
  await page.getByText('fixture-usdc-a', { exact: true }).waitFor()
  await page.getByText('US$ 1,02 · R$ 5,25', { exact: true }).waitFor()
  const beforeLink = await portfolio()
  await click('Vincular à carteira')
  await page.getByRole('button', { name: 'Vincular à carteira' }).waitFor({ state: 'hidden' })
  const afterLink = await portfolio()
  assert.equal(afterLink.assets.length, beforeLink.assets.length + 1)
  assert.equal(afterLink.events.length, beforeLink.events.length)
  assert.equal(afterLink.report.positions.length, beforeLink.report.positions.length)
  await click('Novo ativo')
  await click('Cadastro manual')
  await fill('ticker', 'USDC')
  await fill('name', 'Stablecoin manual sintética')
  await fill('market', 'Carteira sintética')
  await select('kind', 'Stablecoin')
  await submit()

  await click('Abrir menu')
  await page.getByRole('link', { name: 'Negociações' }).click()
  await click('Importar')
  await fill(
    'content',
    'at,type,ticker,quantity,price,fee,externalId\n2026-06-26T18:00:00Z,BUY,USDC,10,0.97,0,import-fixture',
  )
  await select('fxPolicy', 'exact')
  await select('fxSide', 'buy')
  await click('Visualizar prévia')
  await click('Identificar ativo na linha 1')
  await click('Buscar no catálogo: Ativo da operação')
  await page
    .locator('dialog')
    .getByRole('button', { name: /USDC · USD Coin \(fixture A\)/ })
    .click()
  await click('Selecionar ativo')
  await click('Aplicar à linha')
  await page.getByText(/BCB\/PTAX · Fechamento · compra/).waitFor()
  await submit()
  const imported = (await portfolio()).events.find((event) => event.externalId === 'import-fixture')
  assert.equal(imported.fx, '5.12345')
  assert.equal(
    imported.assetId,
    afterLink.assets.find((asset) => asset.market === 'Rede sintética A').id,
  )
  const quoted = await portfolio()
  assert.equal(quoted.report.positions.find((p) => p.assetId === imported.assetId).marketValue, '10.2')
  await click('Abrir menu')
  await page.getByRole('link', { name: 'Dados de mercado' }).click()
  await page.getByRole('heading', { name: 'Cotações automáticas' }).waitFor()
  const automaticRow = page.getByRole('row').filter({ hasText: 'CoinGecko · preço agregado' })
  await automaticRow.getByRole('cell', { name: 'USDC', exact: true }).waitFor()
  await automaticRow.getByRole('cell', { name: '5,25', exact: true }).waitFor()
  await click('Atualizar cotações')
  await page.getByText(/Cotações: 0 novas/).waitFor()
  await click('Sincronizar agora')
  await click('Ver histórico')
  await page.getByRole('cell', { name: 'USD 1,0123456789', exact: true }).waitFor()
  await page.getByLabel('Só pendências').check()
  await page.getByRole('button', { name: 'Informar cotação', exact: true }).first().click()
  const check = page.getByLabel(/Confirmo a referência manual/)
  await check.waitFor()
  const when = page.locator('dialog [name="at"]')
  const day = (await when.getAttribute('min')).slice(0, 10)
  await fill('at', `${day}T14:00`)
  await fill('price', '1.012345')
  await fill('source', 'Fixture do histórico')
  assert.equal(await check.evaluate((input) => input.checkValidity()), false)
  await check.check()
  await submit()
  await page
    .getByText(/Manual registrada/)
    .first()
    .waitFor()
  const price = (await portfolio()).prices.find((p) => p.source === 'Fixture do histórico')
  assert.equal(price.assetId, imported.assetId)
  assert.equal(price.at, `${day}T17:00:00.000Z`)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await click('Ocultar histórico')
  await click('Abrir menu')
  await page.getByRole('link', { name: 'Negociações' }).click()

  await click('Nova operação')
  await click('Trocar / Converter')
  await select('fromAssetId', { label: 'TEST · Teste · Ativo de teste' })
  await click('Buscar no catálogo: Recebo')
  await page
    .locator('dialog')
    .getByRole('searchbox', { name: 'Pesquisar no catálogo' })
    .fill('fixture-usdc-b')
  await page
    .locator('dialog')
    .getByRole('button', { name: /USDC · USD Coin \(fixture B\)/ })
    .click()
  await click('Vincular à carteira')
  await fill('at', '2026-06-26T15:41')
  await fill('fromQuantity', '3')
  await fill('toQuantity', '45')
  await select('currency', 'USD')
  await fill('gross', '50')
  await fill('priceSource', 'Fixture sintética')
  await click('Visualizar prévia')
  await page.getByText(/Saldo insuficiente para a quantidade/).waitFor()
  assert.ok(await page.getByRole('button', { name: 'Confirmar troca' }).isDisabled())
  await click('Voltar')
  await fill('fromQuantity', '1')
  await click('Visualizar prévia')
  await page.getByText('Equivalentes em USD', { exact: true }).waitFor()
  await page.getByText('Equivalentes em BRL', { exact: true }).waitFor()
  await page
    .locator('dialog')
    .getByText('Valor da taxa', { exact: true })
    .locator('xpath=following-sibling::dd[1]')
    .getByText('US$ 0,00', { exact: true })
    .waitFor()
  await page.getByText(/BCB\/PTAX · Fechamento · venda/).waitFor()
  assert.equal(
    (await portfolio()).events.some((event) => event.type === 'SWAP'),
    false,
  )
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    assert.ok(
      await page.locator('dialog').evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth),
      `Prévia da troca excede ${width}px`,
    )
    if (process.env.PREVIEW_DIR)
      await page.screenshot({ path: `${process.env.PREVIEW_DIR}/vertice-troca-${width}.png` })
  }
  await submit()
  const swap = (await portfolio()).events.find((event) => event.type === 'SWAP')
  assert.equal(swap.fx, '5.12399')
  assert.equal(swap.gross, '50')
  assert.equal(swap.toQuantity, '45')
  await page
    .getByText(/Permuta ·/)
    .first()
    .waitFor()
  await page
    .getByRole('row')
    .filter({ hasText: 'Permuta ·' })
    .getByRole('button', { name: 'Editar' })
    .click()
  await page.getByRole('dialog', { name: 'Editar negociação' }).waitFor()
  const received = page.locator('dialog [name="toQuantity"]')
  assert.equal(await received.inputValue(), '45')
  await received.fill('4a5')
  assert.equal(await received.inputValue(), '45')
  assert.equal(await received.evaluate((el) => el.checkValidity()), false)
  await received.fill('45.123456789012345678901234')
  assert.equal(await received.inputValue(), '45,123456789012345678901234')
  await fill('gross', '1.234,56')
  assert.equal(await page.locator('dialog [name="gross"]').inputValue(), '1234,56')
  await fill('reason', 'Correção de teste')
  await submit()
  const correctedSwap = (await portfolio()).events.find((event) => event.type === 'SWAP')
  assert.notEqual(correctedSwap.id, swap.id)
  assert.equal(correctedSwap.at, swap.at)
  assert.equal(correctedSwap.toQuantity, '45.123456789012345678901234')
  assert.equal(correctedSwap.gross, '1234.56')
  assert.equal(correctedSwap.fx, '5.12399')

  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('link', { name: 'Dados de mercado' }).click()
  await page.getByLabel('Data de Brasília (opcional)').fill('2026-06-27')
  await page.getByLabel('Data permitida').selectOption('previous')
  await click('Consultar')
  await page
    .getByText(/Anterior a 27\/06\/2026/)
    .first()
    .waitFor()
  await page.getByLabel('Valor', { exact: true }).fill('2')
  await page.getByText('R$ 10,25', { exact: true }).waitFor()
  await page.getByText('Consultar histórico por período', { exact: true }).click()
  await page.getByLabel('Data inicial', { exact: true }).fill('2026-06-26')
  await page.getByLabel('Data final', { exact: true }).fill('2026-06-27')
  await click('Consultar período')
  await page.getByRole('cell', { name: '5,12345', exact: true }).waitFor()

  const beforeTax = await portfolio()
  const taxSheets = [
    'Meu DARF',
    'Ficha renda variável tributada',
    'Ficha renda variável isenta',
    'Ficha fundos imobiliários',
    'Ganho de Capital Criptos',
    'Cripto – IN 1888 / DeCripto',
    'Ganhos no exterior',
    'Informe anual',
    'Gerador de declaração',
  ]
  const taxYear = page.getByLabel('Ano-calendário')
  const taxMonth = page.getByRole('combobox', { name: 'Competência', exact: true })
  const memory = page.getByRole('heading', { name: 'Memória de cálculo', exact: true })
  const taxView = async () => {
    const response = await page.request.get(`${origin}/api/tax?year=2026`)
    assert.ok(response.ok())
    return response.json()
  }
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    for (const sheet of taxSheets) {
      if (width < 1025) await click('Abrir menu')
      await click('I.R.')
      assert.deepEqual(await page.locator('#taxNav a').allTextContents(), taxSheets)
      await page.getByRole('link', { name: sheet, exact: true }).click()
      await page.getByRole('heading', { level: 1, name: sheet, exact: true }).waitFor()
      await memory.waitFor()
      if (sheet === 'Meu DARF' && width === 1440) {
        await taxYear.selectOption('2025')
        await page.getByText(/Exercício 2026\./).waitFor()
        await memory.waitFor()
        await taxMonth.selectOption('1')
        await page.locator('.taxEvents summary').filter({ hasText: 'TEST' }).first().waitFor()
        await taxYear.selectOption('2026')
        await taxMonth.selectOption('6')
        await memory.waitFor()
        // A previsualização não cria uma versão. A segunda revisão preserva a primeira.
        for (const revision of [1, 2]) {
          await click('Dados fiscais')
          await page.locator('dialog [name="resident"]').check()
          await select(`custody${beforeTax.accounts[0].id}`, 'BR')
          await fill(`country${beforeTax.accounts[0].id}`, 'BR')
          if (revision === 2) {
            await page.getByText('Retenções e pagamentos mensais', { exact: true }).click()
            await page
              .locator('dialog summary')
              .filter({ hasText: /^Junho$/ })
              .click()
            await fill('m6commonIR', '0,25')
          }
          await click('Revisar apuração')
          await page.getByRole('button', { name: 'Confirmar versão' }).waitFor()
          assert.equal((await taxView()).revision, revision - 1)
          await fill('reason', `Conferência sintética ${revision}`)
          await page.getByLabel('Revisei e confirmo estes dados fiscais.').check()
          await submit()
          await page.getByRole('heading', { name: `Versão ${revision}`, exact: true }).waitFor()
        }
        assert.equal((await taxView()).settings.months.find((m) => m.month === 6).commonIR, '0.25')
        await page.getByText('Histórico de versões', { exact: true }).click()
        await page.getByRole('button', { name: /Conferência sintética 1/ }).click()
        await page.getByRole('heading', { name: 'Versão arquivada 1' }).waitFor()
        await click('Voltar à apuração atual')
        await page.getByRole('heading', { name: 'Versão 2', exact: true }).waitFor()
      }
      assert.equal(await taxYear.inputValue(), '2026')
      if (taxSheets.indexOf(sheet) < 6) assert.equal(await taxMonth.inputValue(), '6')
      if (sheet === 'Informe anual') {
        const operation = page.locator('.taxEvents details').filter({ hasText: imported.id }).last()
        await operation.locator('summary').click()
        await operation.getByText('5,12399', { exact: true }).waitFor()
        const downloading = page.waitForEvent('download')
        await click('Planilha anual (CSV)')
        const csv = await downloading
        assert.equal(csv.suggestedFilename(), 'vertice-ir-2026.csv')
        const contents = await readFile(await csv.path(), 'utf8')
        assert.ok(contents.includes(imported.id) && contents.includes(correctedSwap.id))
        assert.ok(!contents.includes(swap.id))
        await csv.delete()
        if (width === 1440) {
          const pdf = await page.pdf({ preferCSSPageSize: true })
          assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
          assert.ok(pdf.length > 5000)
        }
        if (process.env.PREVIEW_DIR)
          await page.screenshot({
            path: `${process.env.PREVIEW_DIR}/vertice-ir-${width}.png`,
            fullPage: true,
          })
      }
      if (sheet === 'Gerador de declaração')
        await page.getByRole('button', { name: 'Copiar', exact: true }).first().waitFor()
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `Excesso horizontal: ${sheet} em ${width}px`,
      )
    }
  }
  const afterTax = await portfolio()
  assert.deepEqual(afterTax.events, beforeTax.events)
  assert.deepEqual(afterTax.report.positions, beforeTax.report.positions)
  assert.deepEqual(afterTax.report.byAccount, beforeTax.report.byAccount)
  assert.deepEqual(afterTax.report.totals, beforeTax.report.totals)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.locator('button.user').click()
  await submit()
  await page.getByText('Demonstração', { exact: true }).waitFor()
  // Outra sessão, em banco descartável: atravessa a interface até o saldo efetivo e o TXT.
  const postFixture = async (path, data) => {
    const result = await page.request.post(`${origin}/api/${path}`, { data })
    assert.ok(result.ok(), `Falha na preparação isolada de ${path}: ${result.status()}`)
    return result.json()
  }
  await postFixture('register', { email: `${randomUUID()}@example.com`, password: randomUUID() })
  const { id: local } = await postFixture('accounts', {
    name: 'Conta local',
    broker: 'Intermediária sintética',
  })
  const { id: foreign } = await postFixture('accounts', {
    name: 'Exterior',
    broker: 'Exchange sintética',
  })
  const { id: etf } = await postFixture('assets', {
    name: 'ETF sintético',
    kind: 'ETF',
    ticker: 'TEST11',
    currency: 'BRL',
    market: 'B3',
  })
  const { id: coin } = await postFixture('assets', {
    name: 'Moeda sintética',
    kind: 'Stablecoin',
    ticker: 'TESTC',
    currency: 'USD',
    market: 'Teste',
  })
  for (const [type, at, gross] of [
    ['BUY', '2026-07-03T15:00:00Z', '1000'],
    ['SELL', '2026-07-06T15:00:00Z', '2000'],
  ])
    await postFixture('events', {
      type,
      at,
      gross,
      quantity: '10',
      currency: 'BRL',
      accountId: local,
      assetId: etf,
    })
  await postFixture('events', {
    type: 'BUY',
    at: '2026-07-08T15:00:00Z',
    gross: '40000',
    quantity: '8000',
    currency: 'BRL',
    accountId: foreign,
    assetId: coin,
  })
  await page.goto(`${origin}/#ir/darf`)
  await page.reload()
  await taxMonth.selectOption('7')
  await click('Dados fiscais')
  await page.locator('dialog [name="resident"]').check()
  await page.locator('dialog [name="complete"]').check()
  await select(`custody${local}`, 'BR')
  await fill(`country${local}`, 'BR')
  await select(`custody${foreign}`, 'FOREIGN')
  await fill(`country${foreign}`, 'US')
  await page.getByText('Classificação fiscal dos ativos', { exact: true }).click()
  await select(`kind${etf}`, 'ETF')
  await page.getByText('Saldos em 01/01 e prejuízos anteriores', { exact: true }).click()
  await fill('losscommon', '100')
  await page.getByText('Retenções e pagamentos mensais', { exact: true }).click()
  await page
    .locator('dialog summary')
    .filter({ hasText: /^Julho$/ })
    .click()
  await fill('m7commonIR', '2')
  await fill('m7paid6015', '100')
  await click('Revisar apuração')
  await fill('reason', 'Verificação sintética de DARF e DeCripto')
  await page.getByLabel('Revisei e confirmo estes dados fiscais.').check()
  await submit()
  const bill = page.locator('#tax-bills > details')
  await bill.locator('summary').first().click()
  await bill.locator('dd').getByText('R$ 33,00', { exact: true }).waitFor()
  await click('I.R.')
  await page.getByRole('link', { name: 'Cripto – IN 1888 / DeCripto', exact: true }).click()
  await page.getByLabel('URL oficial da prestadora').fill('https://exchange.example.org')
  await page.getByLabel(/Conferi a competência/).check()
  const generated = page.waitForEvent('download')
  await click('Validar e baixar TXT')
  const txt = await generated
  assert.equal(txt.suggestedFilename(), 'decripto-2026-07.txt')
  assert.equal(
    await readFile(await txt.path(), 'utf8'),
    '0110|08072026|I|40000,00|0,00|TESTC|8000|Exchange sintética|https://exchange.example.org|US\r\n',
  )
  await txt.delete()
  // O preço e a moeda do saldo não dependem da base selecionada na interface.
  for (const currency of ['USD', 'BRL']) {
    const { id } = await postFixture('assets', {
      ticker: currency,
      market: 'Caixa contábil',
      name: `Caixa de teste ${currency}`,
      currency,
      kind: 'Caixa',
    })
    await page.goto(`${origin}/#ativo/${id}`)
    await page.reload()
    await page.getByRole('heading', { name: 'Posição atual' }).waitFor({ state: 'hidden' })
    await page
      .locator('main .titleBar')
      .filter({ hasText: `Caixa de teste ${currency}` })
      .getByRole('button', { name: 'Nova operação' })
      .click()
    await select('type', 'DEPOSIT')
    assert.equal(await page.locator('dialog [name="currency"]').inputValue(), currency)
    assert.equal(await page.locator('dialog [name="price"],dialog [name="gross"]').count(), 0)
    await select('assetId', coin)
    assert.ok(await page.locator('dialog [name="price"]').isVisible())
    await select('assetId', id)
    await fill('quantity', '696,82')
    await submit()
    await click(currency)
    const current = await page.request.get(`${origin}/api/state?base=${currency}`)
    const state = await current.json()
    const position = state.report.positions.find((p) => p.assetId === id)
    assert.equal(position.marketValue, '696.82')
    assert.equal(position.price, '1')
    assert.equal(position.average, '1')
    assert.equal(
      state.prices.some((p) => p.assetId === id),
      false,
    )
    await page.getByText(/Cada unidade de caixa vale/).waitFor()
  }
  // Cenário mensal isolado: 12 avaliações manuais e créditos em meses distintos.
  await postFixture('register', { email: `${randomUUID()}@example.com`, password: randomUUID() })
  const { id: incomeAccount } = await postFixture('accounts', {
    name: 'Conta de teste',
    broker: 'Corretora de teste',
  })
  const { id: incomeAsset } = await postFixture('assets', {
    ticker: 'TEST3',
    name: 'Teste de proventos',
    kind: 'Ação brasileira',
    currency: 'BRL',
    market: 'B3',
  })
  const event = { accountId: incomeAccount, assetId: incomeAsset, currency: 'BRL' }
  await postFixture('events', {
    ...event,
    type: 'BUY',
    at: '2025-01-02T16:00:00Z',
    quantity: '100',
    price: '100',
  })
  const series = ['104', '106', '101', '99', '108', '113', '110', '118', '126', '121', '119', '124']
  for (const [i, price] of series.entries()) {
    const at = `2025-${String(i + 1).padStart(2, '0')}-25T15:00:00Z`
    await postFixture('prices', { assetId: incomeAsset, currency: 'BRL', at, price, source: 'Teste' })
    const paid = { 1: '50', 4: '30', 7: '120', 9: '40', 11: '25' }[i]
    if (paid) await postFixture('events', { ...event, type: 'DIVIDEND', at, quantity: paid })
  }
  await page.goto(`${origin}/#resultados`)
  await page.reload()
  await click('BRL')
  await page.getByLabel('Período da evolução').selectOption('2025')
  await page.locator('.evIncomeTop').getByText('R$ 265,00', { exact: true }).waitFor()
  await click('Registrar provento')
  await select('assetId', incomeAsset)
  await fill('at', '2025-03-13T14:00')
  await fill('quantity', '35,00')
  await submit()
  await page.locator('.evIncomeTop').getByText('R$ 300,00', { exact: true }).waitFor()
  await page.getByLabel('Filtrar proventos por ativo').selectOption(incomeAsset)
  await page.locator('.evLegend button').filter({ hasText: 'IBOV' }).click()
  assert.equal(
    await page.locator('.evLegend button').filter({ hasText: 'IBOV' }).getAttribute('aria-pressed'),
    'false',
  )
  await page.locator('.evLegend button').filter({ hasText: 'IBOV' }).click()
  assert.equal(await page.locator('.evTable tbody tr').count(), 12)
  assert.equal(
    await page.locator('.evTable tbody tr').first().locator('td').nth(2).innerText(),
    '+4,00%',
  )
  assert.equal(
    await page.locator('.evLegend button').filter({ hasText: 'IBOV' }).locator('b').innerText(),
    '+18,00%',
  )
  await page.locator('.evCharts').getByText('Início', { exact: true }).waitFor()
  await click('Mar/25')
  await page.locator('.evBreakdown').getByText('TEST3 · Dividendo').waitFor()
  await click('Mar/25')
  const downloadEvolution = page.waitForEvent('download')
  await click('Exportar CSV')
  const monthly = await downloadEvolution
  assert.equal(monthly.suggestedFilename(), 'evolucao-2025-01-2025-12-BRL.csv')
  assert.ok((await readFile(await monthly.path(), 'utf8')).includes('Proventos brutos'))
  await monthly.delete()
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 960 })
    await page.locator('.evCharts .recharts-bar-rectangle').first().waitFor()
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.recharts-wrapper')].every((el) => el.clientWidth <= innerWidth),
    )
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Evolução excede ${width}`,
    )
    if (process.env.PREVIEW_DIR)
      await page
        .locator('.evolution')
        .screenshot({ path: `${process.env.PREVIEW_DIR}/mensal-${width}.png` })
  }
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('link', { name: 'Visão geral', exact: true }).click()
  const wealth = page.locator('.portfolioStats .stat').first()
  const ibov = page.locator('.evLegend button').filter({ hasText: 'IBOV' })
  await wealth.getByText('R$ 12.400,00', { exact: true }).waitFor()
  await click('USD')
  await wealth.getByText('US$ 2.066,67', { exact: true }).waitFor()
  await ibov.getByText('-1,67%', { exact: true }).waitFor()
  await page.locator('.evCharts').getByText('US$ 2.066,67', { exact: true }).waitFor()
  await click('BRL')
  await wealth.getByText('R$ 12.400,00', { exact: true }).waitFor()
  await ibov.getByText('+18,00%', { exact: true }).waitFor()
  await page.locator('.evCharts').getByText('R$ 12.400,00', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'OK: layouts, cenários, cadastro, catálogo, importação com colisão de ticker, troca com saldo, PTAX histórica, estorno, nove fichas de I.R., versões, DARF, PDF, CSV, TXT DeCripto, caixa USD/BRL automático, variações, evolução mensal, proventos e saída.',
  )
} finally {
  await browser?.close()
  web?.kill('SIGTERM')
  await api.close()
  await db.close()
}
