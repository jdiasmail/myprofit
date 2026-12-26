# WAC-1.3 — especificação contábil gerencial

## 1. Escopo e precisão

A unidade de cálculo é a posição **proprietário × conta × ativo × moeda de relatório**. A média consolidada é a soma dos custos dividida pela soma das unidades, não a média das médias. A alienação consome o estoque da conta indicada. Este critério gerencial não determina a base fiscal aplicável a um país.

Valores de entrada são strings decimais (até 24 dígitos inteiros e 24 fracionários); Decimal.js com 60 algarismos significativos e arredondamento de empate para o par no domínio. A projeção monetária é serializada com até 32 casas, sem arredondar centavos após cada operação. Quantidades permanecem decimais. Conversão para ponto flutuante somente para coordenadas e visualização de gráficos. Ausência de informação é null, nunca preço inventado. Preço de aquisição não vira cotação de mercado.

Ordem: data/hora efetiva normalizada em UTC e sequência de registro para desempate. Em um mesmo instante, os eventos precedem a marcação a mercado. Uma operação retroativa desencadeia replay e alerta. Um estorno exclui o evento dos cálculos ativos mas mantém documento, partidas e motivo. As projeções ignoram outros usuários e nunca persistem uma simulação.

## 2. Definições

Para quantidade Q, custo remanescente C, custos acumulados de compras B, receitas líquidas de vendas S, unidades adquiridas U e vendidas V, resultado realizado R, receitas I, despesas D, tributos T e última cotação P:

| Indicador                            | Regra                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Médio contábil                       | C / Q para Q > 0                                                                                             |
| Médio histórico de compra e de venda | B / U e S / V, cada um somente com denominador positivo                                                      |
| Capital líquido negociado            | B − S. Se negativo, as vendas já superaram o desembolso líquido de compras.                                  |
| Aporte líquido                       | Valor externo de depósitos − retiradas; não é B − S.                                                         |
| Patrimônio                           | Soma de Q × P dos instrumentos em custódia, incluindo caixa registrado, sem somar suas exposições novamente. |
| Resultado em aberto                  | Q × P − C; zero para posição zerada.                                                                         |
| Resultado financeiro                 | R + resultado em aberto + I − D − T.                                                                         |
| Equilíbrio financeiro                | (C − R − I + D + T) / Q. Não truncar resultados negativos. Indefinido para Q ≤ 0 ou histórico incompleto.    |

O equilíbrio resolve resultado financeiro igual a zero, sem presumir taxas de uma futura venda. Em uma sequência simples de compras e vendas, C − R = B − S. Aportes de ativos, transferências entre contas, taxas em ativo e eventos societários podem romper essa identidade simplificada na posição individual. O capital negociado continua separado do saldo de caixa.

## 3. Transições

- **BUY:** acrescentar q a Q e o bruto mais taxa monetária a C e B. Se houver valor bruto informado, ele prevalece sobre preço unitário; se ambos forem enviados, devem concordar ao centavo.
- **SELL:** antes da venda retirar C × q / Q (C integral no fechamento). Realizar receita líquida menos custo retirado. Somar a receita líquida a S. O médio das unidades remanescentes não muda. Zeragem reinicia a base contábil; a próxima aquisição abre novo ciclo, sem apagar a memória de R, B e S. Ciclos são por conta. A seleção por período usa mês/ano UTC, e a média na seleção usa BUY nas unidades originais.
- **TRANSFER:** mover quantidade e custo proporcional para outra conta do mesmo dono. Sem venda, compra ou fluxo externo. Um destino ausente é inválido. Taxas são despesas separadas.
- **SWAP:** um identificador e duas pontas. A saída realiza a diferença entre valor justo líquido e custo proporcional. A entrada recebe custo bruto pelo mesmo valor justo. Sem valor de referência, as quantidades subsistem e o resultado e a nova base ficam pendentes.
- **DEPOSIT / WITHDRAWAL:** alterar quantidade e fluxo externo pelo valor informado. Entrada adiciona base pelo valor declarado; saída baixa custo proporcional sem simular venda. A valorização de ativos retirados em espécie não é registrada como ganho de venda.
- **OPENING_BALANCE:** importar estoque e custo, sem afirmar aporte ou compra. Histórico anterior desconhecido: o resultado é o do período registrado, e o equilíbrio de toda a vida do ativo fica pendente, inclusive na consolidação.
- **DIVIDEND / INTEREST:** reconhecer receita atribuída ao ativo. **TAX / FEE:** reconhecer tributo ou despesa. Nesses quatro tipos o montante é o bruto, ou quantidade × preço, ou a própria quantidade monetária na ausência de preço. Não altera o estoque do pagador do dividendo.
- **STAKING_REWARD / AIRDROP:** reconhecer estoque, custo e receita ao mesmo valor justo, sem registrar compra. **STOCK_DIVIDEND:** unidades adicionais sem novo custo nesta metodologia.
- **SPLIT / REVERSE_SPLIT / CORPORATE_ACTION:** o campo quantidade é fator multiplicativo (ex.: 2 ou 0,5). Reexpressar estoque e quantidades históricas da conta, preservar custo total e invalidar marcações anteriores ao evento. O tipo genérico modela somente mudança de razão. Informar os eventos de todas as contas atingidas.
- **OPTION_EXERCISE:** baixa do prêmio e entrada do objeto pelo prêmio mais o desembolso de exercício e taxa. O desembolso adicional, sem contar o prêmio novamente, entra no volume de compras. **OPTION_EXPIRATION:** baixa e perda do custo remanescente das unidades vencidas. Metodologia para opções compradas, não lançadas.
- **ADJUSTMENT:** quantidade assinada e justificativa obrigatória. Saída reduz custo proporcional; entrada positiva exige base conhecida para apurar custo. Uma confirmação que zere exatamente um déficit encerra a quantidade a custo zero, sem fabricar resultado de compra ou venda. A ausência de custo de uma alienação indevida não se resolve só com o ajuste de saldo: reverta ou complete o histórico.

**Taxa da operação:** o campo de taxa monetária ou em ativo, quando ausente ou nulo, vale zero e não gera alerta na conciliação. Isso não preenche o campo no histórico nem dispensa a cotação necessária para valorar uma taxa positiva em ativo. A saída de unidades da posição pagadora realiza valor justo menos custo baixado, e o valor justo é despesa no ativo de origem. A operação não deduz novamente esse valor como taxa em dinheiro. Ver [ADR 010](./docs/adr/010-taxa-ausente.md).

**Caixa vinculado:** em BUY, SELL, DIVIDEND, INTEREST, FEE e TAX, um ativo de caixa na mesma moeda pode receber ou pagar o líquido. Uma baixa de moeda estrangeira realiza a variação entre valor na data e base histórica do caixa. Sem vínculo, a liquidação permanece em conta de controle fora das posições. Não acompanhe caixa parcialmente: sua falta de baixas pode superestimar o patrimônio.

**Trocar / Converter (WAC-1.1):** o cálculo WAC anterior continua para o histórico. BTC ↔ USDC e BTC ↔ ETH são SWAP, sem presumir paridade da stablecoin. IBIT com caixa USD é BUY ou SELL com liquidação; a exposição equivalente usa a composição vigente, sem movimentar o Bitcoin direto. Na **FX_CONVERSION**, cada relatório usa o montante bruto efetivamente negociado na sua moeda: a baixa consome custo proporcional, realiza a diferença, e a entrada usa o bruto como custo. A taxa em moeda reduz as unidades da moeda em que foi paga; a taxa em terceiro ativo segue a regra de taxa em ativo. FX_CONVERSION não aumenta o giro negociado nem o fluxo externo. A taxa executada é BRL entregue ou recebido dividido pelo USD da outra perna, antes das taxas; a PTAX eventual é referência separada. A prévia não lança nada e o estorno exclui ambas as pernas e as taxas. Ver [ADR 005](./docs/adr/005-trocas.md).

## 4. Preços, moeda e exposição

**Valor nominal do caixa (WAC-1.2):** para caixa e moeda fiduciária USD ou BRL, a unidade vale 1 quando expressa na própria moeda. No replay, um aporte de 696,82 USD sem preço passa de custo e avaliação pendentes a US$ 696,82 mesmo sem marcação de mercado. Sem evidência de câmbio, o valor em BRL continua pendente. Custos e preços explícitos de operações antigas permanecem registrados. O valor nominal não se aplica a stablecoins. Ver [ADR 014](./docs/adr/014-caixa-nominal.md).

O câmbio é BRL por USD no instante do fluxo ou cotação: USD × fx → BRL; BRL / fx → USD. O custo nasce na moeda-base com o câmbio histórico de cada aquisição. Um câmbio ausente afeta a conversão, não o valor na própria moeda. O painel usa a última marca informada até cada instante, sem interpolar. Registre explicitamente estimativas como ESTIMATED; as fontes, datas e tipo de preço permanecem consultáveis.

A PTAX usa o fechamento publicado e o lado escolhido, preservando ambas as taxas e datas de referência. Política anterior não é implícita em lançamentos; não se usa fechamento futuro (inclusive no mesmo dia). Sem cotação aplicável, não converter. A referência escolhida fica no lançamento; para lacunas antigas, um complemento confirmado e auditável entra no replay sem substituir o original. Ver [ADR 004](./docs/adr/004-ptax.md).

**Projeção de leitura em BRL/USD** ([ADR 017](./docs/adr/017-moeda-da-carteira.md)): para eventos e preços sem taxa na outra moeda, usar somente na exibição o último fechamento PTAX publicado até o instante de cada registro (até 14 dias anteriores). Para o caixa estrangeiro, usar a PTAX do instante de avaliação como marca automática. Não alterar o lançamento, o cálculo fiscal, o comprovante nem a taxa executada.

A última cotação automática em USD ou BRL pode valorar a posição após o replay, quando for mais recente que a cotação manual e que qualquer evento que invalide a marca. A cotação manual prevalece no empate. Um corte anterior à cotação automática nunca a usa. A marca automática não entra na série de patrimônio, no resultado realizado, na base de custo ou no valor justo das operações. Para criptoativos, o provedor informa diretamente o preço em BRL. Para ações, ETFs e ADRs dos EUA, a avaliação em BRL usa o preço do pregão regular em USD multiplicado pela última PTAX já publicada no instante do preço, no lado configurado. Sem essa referência, permanece disponível a avaliação em USD. Para ativos da B3 com cotação automática em BRL, o valor equivalente em USD é o preço em reais dividido pela PTAX aplicável na mesma política. Sem PTAX só se aplica a moeda de origem. Ver [ADR 011](./docs/adr/011-cotacoes-eua.md) e [ADR 012](./docs/adr/012-diretorios-cotacoes.md). O custo em BRL de uma aquisição em USD continua dependendo do câmbio histórico, separado do valor de mercado em BRL. Ver [ADR 009](./docs/adr/009-cotacoes-automaticas.md).

Por par fundo/subjacente vale a última relação efetiva, inclusive zero para encerrar. UNITS multiplica cotas pela razão vigente. WEIGHT multiplica cotas pelo NAV unitário (ou mercado na ausência de NAV) e pela fração, dividindo pelo preço do subjacente. DELTA recebe a sensibilidade efetiva em unidades por contrato, já ajustada por multiplicador. O grafo agrega caminhos por instrumento de origem e detecta ciclos. Não some as linhas de exposição entre si para medir patrimônio.

No fundo de um único subjacente por unidades, atribui-se 100% do custo e do resultado. Para cestas, aplica-se o peso vigente, ou a fração de valor por unidades. É uma atribuição gerencial pela composição de referência, não uma reconstrução da contribuição passada de cada componente. O preço médio equivalente é o custo alocado dividido pelas unidades equivalentes; equilíbrio usa a mesma equação financeira alocada. A participação usa valor equivalente a preço do subjacente / patrimônio. Mercado do instrumento, NAV e valor subjacente são campos distintos. Saldos negativos continuam visíveis; o cenário só com saldos positivos é uma hipótese, não uma correção.

## 5. Retorno e risco

**Variação simples, WAC-1.3.** As razões são frações decimais; só a apresentação multiplica por 100. Consideram o histórico registrado, na moeda do relatório, e a avaliação atual, inclusive a última marca automática aplicável. Não são variações diárias nem substituem o TWR.

- **Em aberto**: resultado em aberto dividido pelo custo remanescente das unidades em carteira. No consolidado, usar a soma dos resultados e dos custos, incluindo caixa, não a média dos percentuais. Posição zerada não tem percentual em aberto.
- **Acumulado do ativo ou da conta**: resultado financeiro dividido pelo custo histórico (custo remanescente + custo das saídas, inclusive das vendas dos ciclos já encerrados). Transferência e exercício movem o custo para o destino sem duplicá-lo. Uma retirada preserva o custo histórico, sem realizar a valorização em espécie.
- **Acumulado da carteira**: soma dos resultados financeiros dividida pelas entradas brutas (aportes, custo de abertura, compras sem caixa vinculado com suas taxas monetárias e desembolsos adicionais de exercício). As vendas e retiradas não reduzem essa base; a reaplicação por compra avulsa conta novamente. Liquidações com caixa, permutas, transferências e conversões internas não são novas entradas. Os denominadores de cada ativo não se somam para obter o da carteira.
- Sem resultado, base estritamente positiva ou saldo conciliável, a razão afetada é nula. Um ajuste torna indisponível a razão acumulada do livro afetado e da carteira. Abertura com custo conhecido permite comparação desde o saldo registrado, não desde uma aquisição desconhecida. O painel não projeta a parte faltante.
- Exemplo: compra de 2 unidades por 100 cada, venda de 1 por 120 e cotação atual de 130. O resultado em aberto é 30 / 100 = 30%; o acumulado é (20 + 30) / 200 = 25%. [Decisão e limites](./docs/adr/015-variacoes.md) · [Testes de replay](./packages/domain/test/changes.test.ts).

**Indicadores da série histórica.**

Série de patrimônio V por instante, com fluxo externo F no fim de cada intervalo. Compras e vendas internas não entram em F. Não há retorno quando faltam avaliações, há saldo negativo, abertura sem histórico, ajuste, exercício ou liquidação monetária incompleta. Em particular, cadastrar apenas compras não constitui uma série de aportes.

- Nominal: (V final − fluxos líquidos posteriores) / V inicial − 1. O denominador é o patrimônio inicial, não uma média de capital.
- TWR: produto de (V atual − F) / V anterior, menos um. Drawdown é o índice encadeado / máximo anterior ou atual − 1; máximo drawdown é o menor valor dessa série.
- MWR/XIRR: valor presente líquido zero por bisseção, ano de 365 dias, investimento inicial negativo, aportes negativos, saques e saldo terminal positivos. Múltiplas trocas de sinal ou raiz fora do intervalo pesquisado retornam null.
- CAGR: índice elevado a 365 / dias, menos um, sem fluxos posteriores e com pelo menos um ano. Volatilidade: desvio amostral de retornos diários × √365. Sharpe: (média diária × 365 − taxa anual) / volatilidade. Ambos exigem pelo menos dois intervalos exatos de 24 horas; Sharpe não se aplica com volatilidade zero.

## 6. Auditoria independente da referência

Os totais fornecidos não revelam as datas nem a ordem das execuções. A demonstração usa uma reconstrução agregada compatível e data técnica oculta; os testes usam também uma decomposição sintética com preços em centavos. Nenhuma série de cotações é inventada.

- IBIT: 8.315 − 4.515 = 3.800 cotas. Custo baixado = 304.117,75 − 104.823,80 = US$ 199.293,95. Realizado = 171.953,55 − 199.293,95 = **−US$ 27.340,40**. Capital negociado = US$ 132.164,20. Médio = US$ 27,5852; equilíbrio = US$ 34,7801.
- 3.800 × 0,00056575 = **2,14985 BTC**. Dividir custo e capital negociado pelas unidades equivalentes dá US$ 48.758,66 e US$ 61.476,01 por BTC, respectivamente.
- Coinbase 1,11667056 mais Binance −0,11162677 mais IBIT = **3,15489379 BTC registrados**. Com Binance efetivamente zerada seriam **3,26652056 BTC**. O médio do cenário positivo é US$ 47.802,30. A confirmação do saldo não comprova o resultado histórico de Bitcoin. Bybit não tem estoque nem operação a inventar.

Casos reproduzíveis: [testes financeiros](./packages/domain/test), [integração e reversões](./apps/api/test/api.test.ts), [apresentação](./apps/web/src/dashboard.test.tsx).

## 7. Separação entre o WAC e o IR-BR-1.0

A metodologia acima continua sendo exclusivamente gerencial. A [matriz de regras fiscais](./docs/IR_MATRIZ.md) governa a projeção de IR. Ela usa o calendário de Brasília e a ordem efetiva dos eventos, pareia day trade antes do estoque posicional, consolida custo por instrumento e regime do titular e preserva as quantidades por conta. Nem exposições econômicas nem cotações atuais entram no replay fiscal. A cobertura de abertura, a retenção e o imposto estrangeiro precisam de evidência própria. Preencher, confirmar ou rever dados fiscais nunca insere ou estorna operações no WAC. Ver [exemplos de replay fiscal](./packages/domain/test/tax.test.ts).

## 8. Evolução mensal — série gerencial de fechamento

A projeção mensal da [ADR 016](./docs/adr/016-evolucao-mensal.md) não muda a série histórica do item 5. Ela recalcula o saldo da última operação de cada par conta/ativo até a competência, inclusive o estoque anterior ao início do filtro. Apura o patrimônio somando quantidade × preço de referência, sem duplicar exposições indiretas. Caixa na moeda-base vale 1. A variação mensal usa como abertura o fechamento do mês anterior. O mês corrente é parcial.

- **Fechamentos diários** ([ADR 019](./docs/adr/019-fechamentos-diarios.md)): usar a última referência válida do próprio mês. No mesmo dia, prevalece a cotação manual aplicável, depois o fechamento histórico persistido e por último uma nova consulta histórica. A marca atual só é candidata no mês corrente. O dia cripto fecha em UTC; a barra em andamento não é um fechamento. Ausência não equivale a zero nem autoriza carregar o preço de outro mês.
- **Compras e vendas**: diferenças mensais dos acumuladores WAC, incluindo as respectivas pernas das permutas e excluindo conversões de caixa. **Realizado**: soma dos resultados das baixas, inclusive parciais. **Proventos**: dividendos e juros brutos da perna primária, uma vez por evento. Não somar novamente o recebimento em caixa.
- **Resultado mensal**: variação do realizado e das receitas líquidas de despesas e impostos, mais a diferença entre o resultado em aberto final e o inicial. Assim, aportar ou retirar dinheiro não é lucro nem prejuízo. Não confundir patrimônio com soma dos proventos recebidos fora do caixa registrado.
- **Variação mensal simples**: resultado do mês dividido pelo patrimônio anterior mais as entradas brutas do mês definidas no item 5. Não pondera o dia da entrada. **Acumulado no filtro**: base de 0% na abertura, antes do primeiro fechamento selecionado; produto de (1 + variação mensal) incluindo o primeiro mês com capital, menos 1; pode divergir do resultado simples desde o início e do TWR. Sem base positiva não calcular a taxa. Meses sem histórico não recebem uma valorização fictícia. Uma lacuna na sequência ativa ou um ajuste impede encadear o período como se tivesse retorno zero. Os fechamentos e créditos conhecidos continuam visíveis.
- **Comparadores**: razão entre os níveis consecutivos, ou fator 1 + taxa mensal / 100 no CDI e IPCA. Quando a referência é de outra moeda, multiplicar o fator pela razão PTAX final/inicial para USD → BRL ou pela inversa para BRL → USD. Usar o fechamento anterior ao filtro como base para níveis e câmbio e incluir todas as taxas mensais selecionadas. Não completar índice ainda não divulgado. O IPCA em dólares é a variação da referência brasileira convertida, não inflação dos EUA.

Exemplo de controle: 2 unidades compradas por 100, fechamento de janeiro a 110, venda de 1 por 120, fechamento de fevereiro a 130, créditos brutos de 7, despesa de 1 e imposto de 2. Em fevereiro, resultado = 20 + 7 − 1 − 2 + (30 − 20) = 34; base = 220. No gráfico janeiro–fevereiro, a abertura é 0%, janeiro é +10% e o acumulado até fevereiro é (1 + 20/200) × (1 + 34/220) − 1 = 27%.
