# Vértice — próxima etapa: catálogo, trocas e PTAX

Continue o desenvolvimento do Vértice no projeto existente em `/Users/jean/Desktop/pessoal/projetos/myprofit`. Atue como engenheiro full-stack sênior com experiência em contabilidade de investimentos. Trabalhe em português. **Implemente, teste e entregue os três recursos funcionando na API e na interface.** Não pare no planejamento nem recrie o projeto.

## Antes de editar

Leia [AGENTS.md](../AGENTS.md), [README.md](../README.md), [ARCHITECTURE.md](../ARCHITECTURE.md), [ACCOUNTING_SPEC.md](../ACCOUNTING_SPEC.md), [ROADMAP.md](../ROADMAP.md), [ADRs](./adr) e as instruções dos diretórios envolvidos. Inspecione o código, a configuração local e o estado atual dos testes. Preserve os dados, volumes, usuários, alterações locais e histórico. Faça backup antes de migrar o banco existente. Não use a carteira pessoal para testes.

É um monorepo pnpm com Node 22.23+, TypeScript, Fastify, Zod, Drizzle, PostgreSQL, Next.js e Decimal.js. O domínio fica em [packages/domain](../packages/domain), a API em [apps/api](../apps/api) e a interface em [apps/web](../apps/web). O MVP já possui autenticação, ativos privados, ledger auditável, custo médio móvel, importação, conciliação, exposição BTC + IBIT, SWAP, liquidação em caixa via metadata.cashAssetId e câmbio manual. Parta desses recursos. Verifique o contrato FxProvider em [market.ts](../packages/domain/src/market.ts) e a view fx_rates nas migrations antes de criar novas estruturas.

## 1. Catálogo dos 200 principais ativos de cada classe

Quero pesquisar e selecionar ativos na hora de registrar uma operação, sem cadastrá-los todos manualmente.

- Implemente um catálogo global persistente e pesquisável pela API, separado dos ativos, contas e posições privados. Selecionar um instrumento deve vinculá-lo à carteira de forma idempotente, sem gerar compras nem saldos. Preserve o cadastro manual e não mescle registros existentes apenas pelo ticker.
- Cubra todas as classes existentes: ações brasileiras e internacionais, ETFs, BDRs, ADRs, FIIs, criptomoedas, stablecoins, títulos públicos, renda fixa, opções, moedas fiduciárias, caixa e outros. Garanta a presença de BTC, USDC, IBIT, USD e BRL, independentemente do ranking. Não confunda instrumentos de mesmo ticker em mercados ou redes diferentes.
- A meta é **200 instrumentos reais por classe**, não 200 no total. Defina e documente um ranking reproduzível por classe, com mercado, métrica, janela, desempate e data. Exemplos: capitalização, volume negociado, patrimônio do fundo ou contratos em aberto. Prefira fontes oficiais ou APIs documentadas e verifique licenças, limites e disponibilidade. Não invente ativos, rankings, preços ou endpoints.
- Se o universo real tiver menos de 200 itens, liste todos os elegíveis. Se a classe não tiver ranking significativo, como caixa ou ativos personalizados, explique o tratamento. Diferencie limitação da fonte de universo pequeno. Informe a cobertura efetiva por classe e qualquer lacuna. Não use duplicatas para preencher cotas.
- Armazene ID estável, nome, ticker, classe, mercado/rede, moeda, identificadores externos, status, fonte, posição no ranking e data de referência. Mantenha o histórico de instrumentos que saírem do ranking. Implemente carga inicial real e atualização idempotente, com cache, limites de requisição e preservação da última carga válida se a fonte falhar.
- Exponha busca por nome, ticker ou identificador, filtros por classe, mercado e moeda, paginação e detalhes. Integre a busca com sugestões nos cadastros, nas duas pontas da negociação e na identificação de ativos importados. Não carregue o catálogo inteiro no navegador.

## 2. Fluxo único de troca entre ativos

Na tela de nova operação, ofereça **Trocar / Converter** com conta, data/hora, “Entrego”, “Recebo”, quantidades, taxas e ativo da taxa. Aceite ativos da mesma classe e de classes diferentes. Mostre saldo disponível, razão de troca, valores bruto e líquido, equivalentes USD/BRL, origem das cotações, custo baixado, resultado realizado e saldos previstos. A prévia não altera o ledger. Revalide no servidor e grave somente após confirmação.

Use o evento contábil apropriado por baixo da mesma interface:

- **BTC → USDC e USDC → BTC:** SWAP com duas pernas inseparáveis. Bitcoin e stablecoin podem ter classes distintas. USDC é um ativo próprio, não caixa USD. Não presuma paridade de 1:1. Use o valor justo documentado na data, sem inventar cotação se faltar; marque a precificação pendente.
- **BTC ↔ ETH:** mesma lógica para dois ativos da mesma classe.
- **IBIT → USD:** SELL de cotas com crédito líquido no caixa USD da conta. **USD → IBIT:** BUY com débito no caixa USD e inclusão da taxa monetária no custo. Não grave SWAP adicional, aporte ou retirada. Atualize a exposição indireta em BTC usando a composição vigente, sem alterar o saldo direto de Bitcoin.
- **USD ↔ BRL:** registre a conversão interna pelos montantes efetivamente negociados, preservando taxa executada, custos e eventual resultado cambial. A PTAX é referência, não necessariamente o preço de execução.

Garanta atomicidade, idempotência e estorno integral de todas as pernas, inclusive taxas. Não conte a mesma taxa duas vezes. Preserve preço médio das unidades remanescentes, ciclos, resultado histórico, equilíbrio e separação entre fluxos internos e externos. Impeça troca de um instrumento por ele mesmo. Sinalize saldo insuficiente sem presumir posição vendida e preserve divergências de importações para conciliação. Não envie ordens, saques ou transferências reais.

## 3. PTAX oficial do Banco Central do Brasil

- Implemente um provedor real, somente leitura, consultando a documentação oficial vigente do BCB para USD/BRL. Valide a integração com uma consulta real e compare a resposta com a fonte. Não use uma taxa comercial genérica como PTAX.
- Suporte última PTAX de fechamento publicada, consulta histórica por data e intervalo, compra e venda. Armazene BRL por 1 USD, data solicitada e efetiva, horário, tipo de boletim, fonte, horário de coleta e qualidade. Use o calendário de publicação e o fuso de Brasília. Não confunda boletim parcial com fechamento.
- Documente e permita configurar a série usada na avaliação gerencial. Não escolha o lado da PTAX simplesmente pelo BUY ou SELL do investimento. USD → BRL multiplica pela taxa; BRL → USD divide por ela. Não use ponto flutuante em cálculos financeiros.
- Em fins de semana, feriados ou antes do fechamento, identifique claramente a última data disponível. Se usar uma taxa anterior para outra data, exija uma política explícita e mostre a diferença. Sem referência aplicável, mantenha o valor pendente. Nunca use dados futuros nem substitua silenciosamente o câmbio executado ou informado pelo usuário.
- Integre a PTAX ao formulário, à prévia de importação, às trocas, ao painel e aos dados de mercado. Mostre fonte, data e lado da taxa. Registre a referência efetivamente utilizada no lançamento para que o replay não dependa de novas chamadas externas. Para preencher lacunas antigas, ofereça prévia e confirmação, sem reescrever eventos. Teste indisponibilidade, cache e retomada.

## Critérios de entrega

1. Preserve autenticação, isolamento entre usuários, validação de origem em localhost e 127.0.0.1, demonstração separada e histórico imutável. Use migrations novas, SQL parametrizado e segredos apenas no ambiente. Não envie dados pessoais, saldos ou extratos aos provedores públicos.
2. Acrescente testes com dados sintéticos identificados e respostas controladas dos provedores. Cubra ranking, paginação, colisão de tickers, atualização sem duplicação, todas as trocas acima em ambos os sentidos, USDC fora da paridade, taxas em terceiro ativo, saldo insuficiente, falha parcial, reenvio, estorno, PTAX histórica e replay sem rede. Verifique que as trocas não alteram aportes ou retiradas usados no TWR/XIRR.
3. Mantenha a regressão BTC + IBIT: 3.800 cotas × 0,00056575 = 2,14985 BTC; exposição registrada de 3,15489379 BTC e 3,26652056 BTC apenas no cenário com Binance zerada. Não confirme ajustes nem invente histórico.
4. Execute pnpm lint, pnpm typecheck, pnpm test, pnpm build, pnpm test:browser e integração em PostgreSQL isolado conforme o README. Corrija falhas, atualize o Compose local e confira a interface em desktop e celular. Verifique também a busca e as operações no navegador.
5. Atualize OpenAPI, README, especificação contábil, ADRs e roadmap. Entregue o link local, comandos de carga e atualização, fontes consultadas, contagem real por classe, uma verificação datada de PTAX e resultados dos testes. Distinga o que foi validado ao vivo do que foi testado apenas com fixtures. Se faltar chave ou licença, avance nas demais partes e descreva a limitação concreta.

Comece inspecionando o estado atual do projeto e prossiga com a implementação.
