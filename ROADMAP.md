# Roadmap por critérios de entrega

## 1. Fundação — implementada para uso local

Monorepo pnpm, Node/TypeScript, migrations PostgreSQL, ambiente Compose e PGlite, autenticação, isolamento por usuário, cadastros, eventos e partidas, custo médio móvel, replay, estornos, exportação, backup e restauração em banco separado. Para confirmar, siga a [verificação](./README.md#verificação).

## 2. MVP funcional — disponível

Dashboard, posições por conta e globais, operações, histórico por ativo, simulador, prévia/confirmação de importação, conciliação com histórico de resolução e indicadores USD/BRL. Foram antecipadas a exposição por composição datada e as métricas de retorno e risco quando a série é suficiente. O caso BTC/IBIT é demonstração e teste, não migração do patrimônio do usuário.

Antes de substituir o controle anterior, conferir extratos reais conta por conta, validar os layouts de cada exportação, completar cotações, câmbio, caixa e custos de abertura e reproduzir os saldos independentemente. Medir o replay em históricos extensos. Sobras: mais variantes de arquivos, agrupamento visual detalhado de resultados por ciclos, geografia econômica além do mercado de negociação e maior cobertura de eventos corporativos.

## 3. Integrações — catálogo, cotações e PTAX

Disponíveis: catálogo global com atualização por fonte e indicação de cobertura, busca além do ranking e cotação automática de criptoativos, ações, ETFs, FIIs, BDRs e ADRs do Brasil e dos EUA em USD e BRL com indicação de defasagem, PTAX oficial com cache e complemento confirmado de lacunas, e troca interna com prévia e confirmação. Pendentes: conexão autenticada somente leitura a corretoras, cotações automáticas para outras classes, ampliação das séries de fechamento, fontes oficiais de fundos e cobertura cambial além de BRL/USD. Priorizar uma fonte por vez, com exemplo real anonimizado, licença de uso, fuso, vigência e testes de falha. Não equiparar stablecoin a moeda fiduciária.

## 4. Análise — parcial

Disponíveis: evolução e comparadores mensais (IBOV, CDI, IPCA, IFIX, IDIV e S&P 500), patrimônio, proventos registrados e estimativas por data ex. Pendentes: correlação, concentração, cenários de rebalanceamento e estresse, atribuição histórica por composição de cada período. Separar cenários de dados reais. Métodos fiscais, FIFO, LIFO e lotes específicos devem ter projeções e provas próprias, sem alterar o WAC gerencial.

## 5. Comercialização — não implantada

Separar organizações, papéis, múltiplas carteiras e assinatura. Antes de expor publicamente: remover referência pessoal, restringir cadastro, adicionar recuperação segura, MFA, RLS, segregação de funções, segredos gerenciados, políticas de retenção e exclusão, verificação de segurança de uploads, limites distribuídos, monitoração, recuperação de desastre e testes de carga. A configuração atual é local e não é uma oferta SaaS pronta.

## 6. Apoio ao IRPF — disponível para 2024–2026

Nove fichas com memória de cálculo, revisões, comprovantes informados, exportações locais e roteiro auxiliar. Ver [matriz fiscal](./docs/IR_MATRIZ.md). Próximos recortes dependem de validação das normas e programas por exercício: outros regimes de renda fixa e derivativos, eventos societários especiais, operações sem prestadora no arquivo mensal e IRPF global. Não há transmissão, pagamento, integração de ordens ou homologação de arquivos pela Receita.
