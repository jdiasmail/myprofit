# Vértice — gestão patrimonial pessoal

Aplicação local para reconstruir posições, resultados e exposição direta e indireta. Não envia ordens, não movimenta recursos e não substitui apuração fiscal. A primeira tela é uma demonstração com três carteiras fictícias: Brasil (ETF de Ibovespa, ação e FII), Global e Diversificada. É possível selecionar ou sortear outra carteira e alternar entre USD e BRL. **Criar uma conta abre uma carteira vazia**, sem copiar a demonstração.

## Iniciar

Recomendado: Docker com Compose e Node.js 22.23+ para gerar a configuração local. Execute na raiz:

```sh
# Somente no primeiro uso, se ainda não houver .env:
node scripts/init-env.mjs
docker compose up -d --build --wait
docker compose ps
```

Abra **[http://localhost:3000](http://localhost:3000)**. O gerador usa uma senha hexadecimal aleatória e recusa sobrescrever a configuração. Em HTTP local, localhost e 127.0.0.1 são aceitos na mesma porta. Use sempre o mesmo endereço para manter a sessão. O banco e a API não publicam portas no host. Para parar, use `docker compose stop`; o volume pgdata mantém os dados. Não remova o volume sem backup. O banco é inicializado com a senha do primeiro boot; alterar só o arquivo não rotaciona essa senha.

Alternativa para desenvolvimento (pare o serviço web do Compose para liberar a porta 3000):

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Use Node 22.23+ e pnpm 10.34.10. Sem DATABASE_URL, o Fastify usa PostgreSQL embarcado via PGlite, persistido em `apps/api/.data/pg`. **É um banco independente do Docker.** Não abra duas instâncias com o mesmo DATA_DIR. Para um servidor PostgreSQL próprio, exporte DATABASE_URL na sessão antes de iniciar. Migrations são automáticas. A web encaminha /api para 127.0.0.1:4000 por padrão; ajuste API_URL antes do build se mudar o destino. APP_ORIGIN deve corresponder à URL pública da interface; HTTPS ativa cookies Secure.

## Primeiro uso

1. Entre em **Entrar → Criar minha conta**. A autenticação é local; use senha única de pelo menos 10 caracteres. Não há recuperação automática por e-mail.
2. Em **Cadastros**, adicione corretoras/contas. Busque um instrumento no catálogo por nome, ticker ou identificador e confira mercado e classe antes de vincular. O cadastro manual permanece disponível. Para dinheiro em conta, use um ativo de caixa por moeda; uma stablecoin não é caixa USD.
3. Registre somente aportes e retiradas **externos** como DEPOSIT e WITHDRAWAL. Para caixa em USD ou BRL, informe apenas a quantidade na moeda do saldo: cada unidade vale 1 automaticamente. OPENING_BALANCE registra estoque e custo de abertura sem afirmar que houve aporte ou compra. Transferências internas são um único evento com destino.
4. Em **Nova operação → Trocar / Converter**, informe o que entregou e recebeu, com quantidades brutas e taxa separada. Revise razão, saldos, valores, cotação, custo e resultado, então confirme. Para compras e vendas avulsas, se o saldo em dinheiro também é acompanhado, escolha **Liquidar em caixa** em compras, vendas, receitas e despesas. Sem isso a aplicação controla o instrumento, mas não presume onde ocorreu a liquidação. Não lance uma segunda retirada para representar a compra. Um caixa sem as baixas correspondentes superestima o patrimônio.
5. Em **Dados de mercado**, consulte as cotações automáticas de criptoativos e de instrumentos vinculados do Brasil e dos EUA. Informe manualmente preços sem cobertura automática, NAV e dados históricos, quando necessários. Caixa na própria moeda dispensa cotação. Para avaliá-lo na outra moeda, registre o câmbio de referência; ele não substitui o câmbio histórico das operações. Em **Composição**, informe unidades, peso fracionário ou delta por unidade, com data e fonte. Para encerrar uma relação registre valor zero.
6. Revise **Conciliação** e compare os saldos com os extratos. A conferência opcional usa saldo e médio imediatamente após o lançamento. Estornos exigem motivo, ajustes exigem justificativa e confirmação. Nenhum alerta corrige dados por conta própria.
7. Abra um ativo para ver memória, eventos e simulador. A troca USD/BRL recalcula cada fluxo pelo câmbio da sua data. Um travessão sinaliza ausência de dados ou indicador inaplicável, não zero. Em **Minha conta** exporte lançamentos, originais, estornos, auditoria e projeções em JSON.

Para mudar o nome de uma conta existente, use **Cadastros → Contas → Renomear**. A corretora, as posições e as operações vinculadas permanecem as mesmas.

Para corrigir um erro, use **Negociações → Editar**, altere os campos, informe o motivo e salve. O original fica na auditoria como estornado e o registro corrigido entra nos cálculos. Nos campos numéricos, digite com vírgula ou ponto decimal. Ao colar valores como `1.234,56`, a máscara separa milhares e decimais sem arredondar nem acrescentar casas.

## Como ler a variação da carteira

Em **Visão geral**, o resultado **em aberto** mostra a diferença entre a avaliação atual e o custo do saldo que você ainda tem. O **acumulado** também inclui vendas, rendimentos, despesas e impostos registrados. Ambos aparecem em dinheiro e em percentual. Toque no ícone de informação para ver as bases e a memória de cálculo. Em **Carteira → Por conta**, compare cada custódia.

Na carteira, o percentual acumulado compara o resultado com as entradas brutas registradas. Por ativo, ele usa o custo histórico das unidades atuais e das que já saíram. Esses indicadores simples não são a variação do dia nem uma taxa anualizada. Para retorno ajustado por fluxos, consulte o TWR em **Rentabilidade**. Um traço indica dado ausente ou cálculo não aplicável; zero significa que o resultado pôde ser calculado. Veja a [metodologia](./ACCOUNTING_SPEC.md#5-retorno-e-risco).

## Evolução e proventos

Na [Visão geral](http://127.0.0.1:3000/#inicio), escolha o período em **Evolução da carteira**. A visão inicial usa os últimos 12 meses, com opções de 3, 6, 24 e 36 meses ou ano-calendário. Troque USD/BRL no topo. Toque em um índice para ligar ou desligar a comparação. O gráfico de barras usa o eixo esquerdo para patrimônio e o direito para a linha de proventos.

Em [Rentabilidade](http://127.0.0.1:3000/#resultados), expanda uma linha do **Resumo mensal** para conferir fontes, posições e pagamentos ou use **Exportar CSV**. O acumulado do gráfico parte de 0% na abertura do período e inclui a variação do primeiro mês. Carteira e índices seguem a moeda do topo, com efeito cambial nas séries de outra moeda; não é o percentual simples do topo. O mês atual é parcial. Na falta de preço ou câmbio, o fechamento fica pendente: informe uma cotação datada para o mês correspondente. Ativos manuais não são associados a instrumentos só pelo ticker.

Em **Proventos**, filtre os créditos por ativo. **Registrar provento** solicita data de crédito e valor bruto total do extrato. Escolha dividendo ou juros, moeda, câmbio da data e, quando aplicável, a liquidação em caixa. Não registre duas vezes um crédito importado. **Estimativas** usa as distribuições disponíveis para papéis vinculados ao catálogo e a posição anterior à data ex. A data ex não é o pagamento; essas estimativas não alteram sua carteira nem a apuração fiscal.

API autenticada: GET /api/evolution?from=2025-01&to=2025-12&base=BRL, até 36 meses. [Método de cálculo](./ACCOUNTING_SPEC.md#8-evolução-mensal--série-gerencial-de-fechamento) · [Fontes, limites e privacidade](./docs/adr/016-evolucao-mensal.md).

## Importação de operações

Vincule ou cadastre os ativos antes ou resolva referências ausentes/ambíguas na prévia, escolhendo o instrumento correto para cada linha. Selecione a conta, use texto UTF-8, CSV, TSV, tabela Markdown, JSON (lista de objetos planos) ou primeira aba XLSX. O cabeçalho deve ser a primeira linha. Até 5.000 linhas por lote; interface com limite de 5 MiB, XLSX de até 16 MB descompactado. Separador do CSV: vírgula ou ponto e vírgula. Exemplo de cabeçalho canônico:

```csv
at,type,ticker,quantity,price,currency,fee,fx,externalId
```

Use quantidades e dinheiro como texto decimal, preferencialmente sem agrupamento de milhar. Data ISO com fuso é preferível. Data sem hora é meia-noite UTC (dia anterior em Brasília); hora sem fuso também é UTC. Selecione a PTAX pelo instante efetivo e confira o dia do boletim na prévia. A tela manual usa a hora local. `fx` é BRL por USD. `gross` pode substituir `price`. O campo `fee` em branco, ausente ou nulo é considerado zero. Para taxas em ativo use `feeAssetId` e `feePrice`. A coluna `cashAssetId` permite liquidar em caixa. Tickers ambíguos exigem ID interno. `externalId` deve identificar a execução, não a ordem com várias execuções.

Os perfis MyProfit, Interactive Brokers Flex Query, Binance, Coinbase e Bybit reconhecem conjuntos de cabeçalhos tabulares, **não** todos os layouts históricos, XML, PDFs ou integrações de conta. Confira a prévia e mapeie manualmente as colunas divergentes. Para SWAP use origem, destino (`toAssetId`, `toQuantity`) e valor justo; ou duas linhas SWAP de sinais opostos com o mesmo identificador, moeda e instante. USDT não é tratado como USD. Negociações precisam estar denominadas em USD ou BRL.

Na importação, é possível consultar PTAX para linhas sem `fx`; selecione o lado e a política, confira cada referência e confirme a mesma prévia. A confirmação revalida o lote e é atômica. Arquivos idênticos na mesma conta, identificadores repetidos e assinaturas iguais sem ID são sinalizados. Atribua IDs distintos a execuções realmente distintas. Um ID com valores conflitantes bloqueia a confirmação. Após estorno, o mesmo arquivo continua reconhecido: lance a correção explicitamente. Não inclua senhas ou chaves nos arquivos.

## Catálogo: carga inicial e atualização

O servidor carrega referências básicas ao iniciar e atualiza o catálogo em segundo plano. O TTL padrão é 24 horas; a checagem ocorre a cada hora. Uma fonte indisponível não substitui a última carga válida. Defina `CATALOG_REFRESH_HOURS=0` para desativar a atualização agendada ou `COINGECKO_DEMO_KEY` no ambiente se for usar a chave do plano Demo. Não exponha a chave na interface.

```sh
# Consultar fontes que estão vencidas ou ainda não têm carga:
docker compose exec -T api node src/catalog-cli.ts
# Forçar tentativa de atualização de todas as fontes:
docker compose exec -T api node src/catalog-cli.ts --force
```

Com servidor local fora do Compose, use `pnpm --filter @carteira/api exec node src/catalog-cli.ts`, com `DATABASE_URL` configurado. Para o modo PGlite em disco, pare a API antes do CLI para não abrir a mesma pasta de dados em dois processos. A atualização interna da API já suporta PGlite, sem outro processo.

`GET /api/catalog` aceita `q`, `kind`, `market`, `currency`, `page`, `limit` e `includeInactive`; `GET /api/catalog/coverage` informa cobertura, fonte, data e lacunas por classe. `GET /api/catalog/{id}` consulta um instrumento; `POST /api/catalog/link` vincula-o à conta autenticada, sem gerar saldo. O vínculo é idempotente, não mescla cadastro manual e não anexa posições de outras contas. Veja [fontes e ranking](./docs/adr/006-catalogo.md).

## Busca além do ranking e cotações sob demanda

Em **Cadastros → Novo ativo**, ou em **Catálogo** na negociação ou importação, pesquise por código, nome ou identificador. A busca e os filtros incluem os diretórios da B3, Nasdaq Trader e CoinGecko, sem o limite de 200 por classe da lista inicial. Selecione o resultado para verificar o preço, data e fonte. Confira a bolsa ou o identificador do projeto antes de vincular: símbolos iguais não significam o mesmo ativo. O vínculo ativa o acompanhamento e não gera compra nem saldo. O cadastro manual continua disponível.

A API autenticada aceita `POST /api/catalog/quote` com o mesmo ID usado no vínculo. Consulta somente dados públicos e retorna a última cotação disponível ou `quote: null`. A cobertura distingue a lista inicial dos instrumentos pesquisáveis. Ver [ADR 012](./docs/adr/012-diretorios-cotacoes.md).

## Cotações automáticas de mercado

**Atualizar cotações**, na Visão geral e em Dados de mercado, consulta preços atuais e informa novas referências, confirmações sem mudança, cache e falhas. Os instrumentos acompanhados têm coletas adicionais a cada 5 minutos, continuamente em cripto e na janela de pregão em bolsa. Ajuste `QUOTE_REFRESH_MINUTES` para 5, 10, 15 ou 30 conforme a cota de requisições. A frequência de consulta não garante preço em tempo real. O catálogo geral mantém a rodada de 30 minutos.

A API consulta o preço agregado em USD e BRL da CoinGecko ao iniciar e a cada 30 minutos, para criptoativos e stablecoins ativos dessa fonte no catálogo. É possível reutilizar `COINGECKO_DEMO_KEY`. **Dados de mercado** mostra a cotação, a fonte e o horário do provedor; a tela do ativo mostra a marca efetivamente usada quando ela é automática. Uma falha preserva a última cotação, que passa a aparecer como defasada após duas horas.

Para ações, ETFs e ADRs dos EUA, a API consulta o preço do pregão regular do Yahoo Finance ao iniciar e a cada 30 minutos. O valor em reais usa o último fechamento PTAX disponível no instante do preço, com o lado configurado. Em **Dados de mercado** aparecem o horário da cotação e a referência cambial. A defasagem conta apenas a janela regular de segunda a sexta em Nova York. SLV, IBIT, CRCL, COIN e IPGP permanecem pesquisáveis mesmo fora dos 200 primeiros de cada classe. Veja a [política de preços dos EUA](./docs/adr/011-cotacoes-eua.md).

Na B3, ações, ETFs, FIIs e BDRs cobertos usam o preço do Yahoo Finance em reais e a conversão inversa pela PTAX para exibição em dólares. Os preços são consultados ao selecionar ou vincular o instrumento e a cada 30 minutos para as referências da lista inicial e os ativos acompanhados, enquanto disponíveis no diretório.

A cotação automática serve para valorar a posição, não informa o preço de execução, o câmbio histórico nem a série de patrimônio. O sistema não presume que uma stablecoin vale US$ 1. Cadastros manuais sem vínculo e outras classes continuam usando cotações manuais. Veja a [metodologia](./docs/adr/009-cotacoes-automaticas.md).

## Fechamentos diários e períodos desligados

Não é necessário deixar a aplicação ligada. Ao religar **com o mesmo banco**, a API procura datas ausentes desde a primeira operação efetiva de cada ativo compatível vinculado ao catálogo e busca os preços históricos disponíveis em segundo plano. Repete a verificação a cada 30 minutos. A última sessão elegível avança às 00:40 UTC. A evolução mensal reutiliza os fechamentos salvos, sem modificar operações. O backup do banco inclui essas tabelas.

Em **Dados de mercado → Fechamentos diários**, use **Sincronizar agora** para antecipar uma tentativa e **Ver histórico → Só pendências** para verificar faltas e divergências. **Informar cotação** exige fonte, horário e confirmação. Uma referência manual é privada: não substitui o original público nem encerra a busca automática. O histórico é limitado à cobertura do provedor; para criptos atendidas pelo histórico da CoinGecko, a busca retroativa cobre até 365 dias. Fora de 2025–2027 podem aparecer feriados como lacunas. Veja a [ADR 019](./docs/adr/019-fechamentos-diarios.md).

API autenticada: `GET /api/closes` (resumo), `GET /api/closes?assetId=…&page=1&pending=true` (até 30 datas), `POST /api/closes/sync` (fila histórica) e `POST /api/quotes/refresh` (preços atuais). Os dois POSTs recebem `{}` e não aceitam listas de ativos do cliente.

## PTAX oficial e trocas

- **Câmbio gerencial:** configure `PTAX_SIDE=sell` (venda, padrão) ou `buy` (compra). Formulário, mercado e importação permitem consultar ou selecionar o lado; seleção de compra/venda do ativo não escolhe a série. O câmbio manual prevalece. A tela de mercado consulta data, intervalo e converte os dois sentidos com a referência exibida.
- **Data efetiva:** no instante da negociação, o boletim precisa ter sido publicado. Para usar um dia anterior, selecione explicitamente essa política. Operações sem evidência aplicável continuam pendentes; a taxa de execução USD ↔ BRL continua determinada pelos montantes negociados, não pela PTAX.
- **Câmbio pendente antigo:** em **Dados de mercado → Preencher câmbio pendente**, revise a prévia e confirme. A confirmação anexa a evidência ao evento, sem editar o original. Para selecionar um período, informe as datas de Brasília. A visualização tenta obter a PTAX histórica quando ela não está em cache e sinaliza seu uso. A referência temporária não é salva no lançamento; o replay da resposta não depende da rede.
- **API:** `GET /api/ptax` aceita `date` (dia) ou `at` (instante), `side=buy|sell`, `policy=exact|previous` e, opcionalmente, `amount` com `from=USD|BRL`. Sem data, retorna o último fechamento publicado. Consulte intervalos em `GET /api/ptax/history?from=AAAA-MM-DD&to=AAAA-MM-DD`. A API de trocas usa `POST /api/exchanges/preview` e `POST /api/exchanges/confirm` com a mesma negociação, token da prévia e chave idempotente. Veja [OpenAPI](http://localhost:3000/api/openapi.json).
- **Verificação ao vivo em 19/12/2026:** último fechamento disponível em 18/12/2026, às 13:04:25.465995 de Brasília, compra de **R$ 5,68010** e venda de **R$ 5,68070** por US$ 1. Foram verificados os dois recursos oficiais do BCB e uma série de 366 dias com 249 fechamentos. Ver [ADR da PTAX](./docs/adr/004-ptax.md).

## Verificação

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
# Teste opcional em navegador após o build local padrão, portas 4000 e 3011 livres:
pnpm exec playwright install chromium
pnpm test:browser
# Integração com PostgreSQL 17 em tmpfs isolado, configuração local já gerada:
docker compose -f compose.test.yaml up --build --abort-on-container-exit --exit-code-from tests
```

Testes usam cenários sintéticos, PGlite em memória ou banco de teste dedicado. Não aponte TEST_DATABASE_URL para uma base pessoal. O teste do navegador inicia a API isolada e o Next de produção, valida quatro larguras de tela e encerra ambos.

## Backup e restauração

No Compose, com o banco ligado, use:

```sh
./scripts/backup.sh
# Use o caminho impresso pelo comando anterior:
./scripts/restore.sh backups/vertice-AAAAMMDDTHHMMSSZ.dump
```

O primeiro cria um dump PostgreSQL em formato custom com permissões restritas. O segundo restaura em **outro banco** na mesma instância, em transação única, e confere a contagem de eventos. Para ativar a cópia após conferência, altere o nome final da base em DATABASE_URL do serviço api e recrie-o. Guarde cópias criptografadas fora da máquina: o dump inclui dados pessoais, hashes e sessões. Em PGlite, pare o processo antes de copiar ou restaurar o diretório inteiro. O JSON de exportação individual não é um dump PostgreSQL.

## Referências

- [Arquitetura e segurança](./ARCHITECTURE.md) · [Metodologia WAC-1.3](./ACCOUNTING_SPEC.md) · [Roadmap e limites](./ROADMAP.md)
- [OpenAPI local](http://localhost:3000/api/openapi.json) · [Saúde da API e banco](http://localhost:3000/api/health)
- GET /api/state aceita base=USD ou BRL, through em ISO 8601 e riskFree como fração anual. Os parâmetros through e riskFree são da API; a tela usa o histórico completo e taxa livre de risco zero.

## Imposto de Renda · pessoa física residente

Acesse [I.R. → Meu DARF](http://localhost:3000/#ir/darf) com sua conta. No celular, abra o menu lateral. O ano-calendário de 2024, 2025 ou 2026 e a competência são preservados na aba; informe, exterior e roteiro usam o ano inteiro. O exercício é o ano seguinte. Não há apuração fiscal dos valores da demonstração.

1. Em **Dados fiscais**, confira residência, titularidade, país do intermediário (duas letras, por exemplo BR ou US) e custódia. Revise a classificação manual quando o cadastro não basta. Marque ETF de renda variável **brasileiro** apenas quando confirmado. Um ETF no exterior é aplicação financeira no exterior, não posse do ativo subjacente.
2. Se a carteira começou depois da aquisição, informe **quantidade e custo fiscal total de abertura em 01/01** por conta e ativo; evite duplicar saldos já lançados no ano. Registre perdas anteriores por modalidade e eventual DARF abaixo do mínimo. Quando houver versão anterior conferida, a primeira revisão oferece reaproveitar cadastros e saldos elegíveis. Revise as sugestões. Se faltarem operações do ano, não marque a cobertura como completa.
3. Informe IRRF e principal já pago por competência. Use zero explícito quando comprovado. Em **Complementos por lançamento**, confira o bruto fiscal, o fechamento de venda da data, a natureza de distribuições, a retenção no Brasil ou o imposto no exterior convertido em reais e a elegibilidade do crédito. **Sugerir PTAX** consulta o histórico público do ano sem alterar o câmbio gerencial. Confira os valores antes de confirmar.
4. **Revisar apuração** não grava. Informe o motivo, confira os dados, marque a confirmação e salve uma versão. Uma pendência pode ser guardada, mas não vira imposto zero. O histórico permite abrir as versões anteriores; após correções, confira as diferenças e os anos seguintes.
5. Abra os totais e lançamentos nas fichas tributada, isenta, FII, cripto e exterior. O **Meu DARF** mostra a memória e leva ao Sicalc, não paga nem emite guia. Em **Cripto – IN 1888 / DeCripto**, selecione o mês; para os casos suportados, confira a prestadora e valide o TXT no sistema da Receita. Nos demais, use o formulário oficial. Em **Informe anual** e **Gerador de declaração**, imprima ou salve como PDF, exporte o CSV de conferência ou copie os campos. O roteiro não é arquivo importável nem substitui os comprovantes e a declaração oficial.

Confira o [recorte legal e as limitações](./docs/IR_MATRIZ.md) e a [ADR 013](./docs/adr/013-apuracao-fiscal.md). O endpoint autenticado GET /api/tax?year=2026 recalcula; acrescente &revision=1 para uma versão. POST /api/tax/preview recebe ano, revisão e complementos; POST /api/tax/confirm exige também token, motivo, UUID idempotente e confirmação. Exemplos de contrato no [OpenAPI](http://localhost:3000/api/openapi.json). A exportação individual contém o histórico fiscal; proteja esses arquivos.
