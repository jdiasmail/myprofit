# Vértice — implementar o módulo de Imposto de Renda

Continue o desenvolvimento do Vértice, minha plataforma de gestão patrimonial, no projeto aberto. Trabalhe em português do Brasil. Quero implementar um módulo de **Imposto de Renda para pessoa física residente fiscal no Brasil**, integrado à carteira existente. Não entregue apenas um plano ou telas estáticas: implemente os fluxos, valide as regras, execute os testes, corrija falhas e deixe a aplicação funcionando no Docker local.

## 1. Antes de alterar o projeto

Leia integralmente [AGENTS.md](../AGENTS.md), [as instruções da web](../apps/web/AGENTS.md), [README](../README.md), [arquitetura](../ARCHITECTURE.md), [especificação contábil](../ACCOUNTING_SPEC.md) e as decisões relevantes em [docs/adr](./adr/). Consulte [o prompt anterior](./PROMPT_CONTINUACAO.md) apenas como histórico: a missão atual é esta. Inspecione o código e o banco sem expor dados pessoais. Não repita importações, limpezas ou ajustes antigos.

Contexto da última entrega: monorepo pnpm, Node 22.23+, Next.js, Fastify, PostgreSQL em Docker e PGlite para testes. Havia 137 testes aprovados. Já existem posições por corretora e conta, compras, vendas, trocas, conversões, taxas, transferências, correções por estorno, importação, conciliação, PTAX histórica e cotações automáticas. Confirme o estado atual antes de trabalhar.

Use subagentes para dividir pesquisa fiscal e fontes oficiais, domínio e auditoria contábil, API e persistência, interface e testes. Coordene os contratos e integre as entregas.

## 2. Experiência desejada

Adicione **I.R.** à navegação principal com submenu acessível no computador e no celular. A referência visual é um menu suspenso com nove opções em lista, separadas por linhas finas. Use o estilo próprio do Vértice, sem copiar a interface de terceiros. A imagem não é necessária: as opções, na ordem, são estas:

1. **Meu DARF** — apuração por competência, tributo calculado, créditos, retenções, compensações, saldo a recolher, vencimento, código de receita e pagamentos registrados. Mostre a memória de cálculo e direcione ao serviço oficial quando necessário. Não apresente uma simulação como guia oficial.
2. **Ficha renda variável tributada** — separar modalidades e grupos fiscais aplicáveis, incluindo operações comuns e day trade, com vendas, custos, despesas, resultados, perdas compensáveis e imposto retido.
3. **Ficha renda variável isenta** — mostrar as operações elegíveis, valores, fundamento e motivo da classificação. Não aplicar automaticamente uma regra de ações a ETFs, BDRs ou outros instrumentos.
4. **Ficha fundos imobiliários** — separar alienações, rendimentos, amortizações, prejuízos e retenções conforme o tratamento aplicável a cada evento.
5. **Ganho de Capital Criptos** — tratar compras, vendas, permutas cripto por cripto, stablecoins, taxas em outro ativo e transferências próprias. Distinguir regimes conforme localização, custódia e período. Não presumir paridade com o dólar.
6. **Cripto – IN 1888 / DeCripto** — identificar a obrigação informativa pertinente à competência, responsáveis, limites, operações incluídas, campos faltantes e prazos. Tratar transição de normas sem duplicar declarações. Gerar arquivo validado quando o leiaute oficial estiver disponível.
7. **Ganhos no exterior** — apurar ações, ETFs e demais aplicações abrangidas, alienações, rendimentos, variação cambial, impostos pagos no exterior e compensações permitidas. Evitar dupla contagem de criptoativos sujeitos ao regime do exterior.
8. **Informe anual** — consolidar bens e direitos, custos e saldos de abertura e encerramento, rendimentos, resultados, impostos e pendências, com detalhes por ativo, instituição e país. Exportar relatório legível e planilha de conferência.
9. **Gerador de declaração** — preparar uma prévia por ficha, grupo, código e campo, com valores e discriminações copiáveis. Indicar o que a carteira não cobre. Somente oferecer arquivo importável se houver especificação oficial compatível e validação efetiva; caso contrário, entregar um roteiro de preenchimento e exportação auxiliar claramente identificados. Não transmitir declarações nem pagar impostos.

Inclua seleção de ano-calendário, exercício e mês quando pertinente. Preserve a seleção ao navegar. Mostre valores em BRL e, nos detalhes, moeda original, referência cambial e fonte. De cada total, permita chegar aos lançamentos que o compõem, à fórmula e à regra usada. Diferencie zero apurado, não aplicável, pendente e estimativa. Não use telas vazias com botões sem ação.

## 3. Regras fiscais e qualidade dos dados

Antes de programar fórmulas, pesquise na internet a legislação e a documentação oficial vigentes **para cada período suportado**. Use fontes primárias: Receita Federal, sistema Normas da RFB, Planalto, Diário Oficial, Banco Central e manuais oficiais do IRPF, Sicalc e obrigações de criptoativos. Confirme mudanças de vigência, especialmente no exterior e na transição IN 1888/DeCripto. Não trate os nomes do menu como prova de obrigação legal.

Documente em uma matriz versionada o regime, vigência, fato gerador, base, alíquota, isenções, limites, compensações, retenções, câmbio, arredondamento, vencimento e links para dispositivos oficiais. Não extrapole regras para anos sem cobertura. Onde não houver evidência suficiente, marque a apuração afetada como pendente e explique o que falta. Não invente números, códigos, integrações ou formatos oficiais.

**A carteira pode ter começado a ser registrada no meio do ano.** Não presuma que o primeiro lançamento é a primeira aquisição nem que a ausência de operações anteriores significa saldo zero. Permita informar, revisar e confirmar saldos e custos fiscais iniciais, prejuízos acumulados, retenções, pagamentos e outros dados externos necessários, sem gerar compras ou aportes fictícios. Mostre a cobertura do período e bloqueie apenas os resultados finais que dependam de dados ausentes.

Verifique se o cadastro permite identificar residência, país, instituição, custódia, tipo fiscal, titularidade e natureza da operação. Solicite somente dados necessários que não possam ser determinados com segurança. Não deduza a jurisdição apenas da moeda ou do ticker. Consolide por contribuinte quando exigido, mantendo a origem por conta. Não confunda exposição indireta com propriedade: possuir IBIT não cria uma segunda posição fiscal em BTC.

## 4. Arquitetura e integridade

- Crie uma camada fiscal separada do motor gerencial WAC, com funções puras em [packages/domain](../packages/domain). Reutilize eventos e referências, não assuma que o resultado gerencial corresponde ao tributável. Use textos decimais e Decimal.js, nunca Number em cálculos financeiros.
- Use somente eventos efetivos e respeite estornos, correções, sequência de replay e datas fiscais. Recalcule competências posteriores afetadas por mudanças retroativas. Não altere silenciosamente originais ou apurações já confirmadas; preserve versões e registre diferenças para revisão.
- Não use a cotação atual como custo fiscal, valor histórico de permuta ou taxa de execução. Reutilize a PTAX oficial somente quando cabível, com data e lado adequados à regra. Taxa operacional ausente vale zero no Vértice; imposto retido desconhecido não é automaticamente zero.
- Implemente endpoints autenticados, validação no servidor, isolamento entre usuários, migrações versionadas, auditoria de complementos e confirmações idempotentes. Não registre históricos, documentos ou segredos em logs. Não modifique a carteira real para testar. Faça backup antes de migrar a instalação local.
- Atualize o contrato da API e documente metodologia, fontes, limitações e decisões em ADR. Não substitua a arquitetura atual nem introduza dependência de corretora para cálculos que podem ser feitos localmente.

## 5. Validação e entrega

Implemente primeiro uma fatia completa, do evento à apuração e à memória de cálculo na interface. Continue até cobrir as nove opções. Não pare na criação do menu. Se alguma integração oficial não for tecnicamente possível, entregue a alternativa verificável e prossiga com as demais.

Use dados sintéticos isolados e exemplos oficiais com resultados esperados calculados independentemente. Teste limites imediatamente abaixo, no valor e acima; transição de mês, ano e regime; múltiplas corretoras; transferência própria; day trade; FIIs; BTC ↔ USDC e BTC ↔ ETH; IBIT e SLV; dividendos e retenções no exterior; câmbio ausente; saldo inicial incompleto; duplicidade; correção, estorno e replay. Verifique que os relatórios patrimoniais preexistentes não mudaram e que outro usuário não consegue consultar ou exportar a apuração.

Execute pnpm lint, pnpm typecheck, pnpm test, pnpm build e pnpm test:browser. Valide também no PostgreSQL isolado pelo Compose de testes. Confira navegação, filtros, detalhes e exportações no navegador, em desktop e celular. Atualize o Docker local sem apagar volumes e verifique a saúde da aplicação em http://localhost:3000.

Ao concluir, informe em português o que ficou disponível em cada opção, períodos e regras validados, fontes oficiais, resultados dos testes, como acessar e eventuais limitações concretas. Comece agora.
