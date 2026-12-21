# Arquitetura do Vértice

**Escopo:** monólito modular para uso pessoal. Uma aplicação Next.js serve a interface e encaminha /api para o processo Fastify. O acesso da web é da mesma origem. Só a API grava no PostgreSQL. Não há execução financeira remota, robôs de ordens ou credenciais de corretora; os provedores de referência são somente leitura.

## Módulos e dependências

| Camada           | Código                                                                                                              | Responsabilidade                                                                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Interface        | [apps/web/app](./apps/web/app)                                                                                      | React, Tailwind, TanStack Query/Table e Recharts. Componentes locais de formulário, diálogo e tabela. Simulação em memória, nunca persistida.                                         |
| HTTP e aplicação | [api.ts](./apps/api/src/api.ts), [auth.ts](./apps/api/src/auth.ts)                                                  | Fastify, Zod, contrato OpenAPI, sessão, autorização, orquestração transacional.                                                                                                       |
| Entrada          | [imports.ts](./apps/api/src/imports.ts)                                                                             | Arquivo → linhas → adaptador/mapeamento → eventos normalizados → prévia → confirmação. O motor não conhece layouts.                                                                   |
| Domínio          | [packages/domain/src](./packages/domain/src)                                                                        | Contabilidade por custo médio, projeções, exposição por grafo, cortes históricos e performance. TypeScript puro, Decimal.js e esquemas Zod. Sem I/O, relógio implícito, React ou SQL. |
| Persistência     | [db.ts](./apps/api/src/db.ts), [repository.ts](./apps/api/src/repository.ts), [ledger.ts](./apps/api/src/ledger.ts) | Drizzle com SQL parametrizado, PostgreSQL via pg ou PGlite, partidas e exportação.                                                                                                    |
| Conciliação      | [reconciliation.ts](./apps/api/src/reconciliation.ts)                                                               | Compara problemas por usuário e moeda; armazena transições e a causa, sem alterar a posição.                                                                                          |

## Escrita, leitura e reconstrução

A API resolve o proprietário pela sessão, nunca pelo corpo. Uma transação bloqueia a linha do usuário durante a leitura ou alteração da carteira. A serialização por usuário protege a confirmação concorrente de importações e a consistência das projeções. O custo é limitar o paralelismo de uma mesma carteira. Cada evento tem versão original JSON, identificador, origem, referência de lote e sequência gerada no banco. As chaves compostas restringem contas, ativos, destinos e taxas ao mesmo proprietário.

Em uma escrita, a API valida o evento, gera os pares contábeis, grava auditoria e compara os problemas em USD e BRL com o estado anterior. A falha de qualquer etapa cancela a transação. O lote é conciliado uma vez ao final. Uma reversão acrescenta um registro motivado; a view de eventos ativos exclui o original estornado. A view de partidas mantém o marcador de estorno. Triggers rejeitam edições, remoções e truncamento das tabelas históricas. Isso protege contra erros de aplicação, não contra um administrador do banco que altere o esquema.

O relatório lê dados ordenados por sequência e aplica a [metodologia](./ACCOUNTING_SPEC.md). O corte **through** filtra por data efetiva inclusive, com as correções hoje conhecidas. Não é uma consulta bitemporal do que era conhecido na data passada. A API expõe valores monetários como strings e desconhecidos como null. O banco não persiste projeções redundantes de custo, ciclos, posições, resultados e exposição. O replay integral simplifica correções retroativas; antes de escalar, medir tempo e memória e introduzir snapshots versionados com invalidação por data.

## Banco e segurança

- [Migrations SQL](./apps/api/migrations) em ordem lexicográfica, checksum registrado, trava transacional e aplicação automática. Nunca editar uma versão aplicada.
- Uma carteira por usuário nesta versão. Senha com scrypt e salt aleatório; verificação em tempo constante. Cookie de sessão opaco HttpOnly, SameSite Strict, escopo /api, sete dias, Secure em origem HTTPS. Só o hash do token fica no banco. Logout revoga a sessão.
- POST exige JSON, rejeita origem inesperada e solicitações cross-site. Rate limiting por IP e limite específico de login/cadastro. A UI renderiza texto pelo React; não interpreta HTML importado. Upload limitado e XLSX com verificação de tamanho declarado. Use arquivos de procedência conhecida.
- Logs operacionais estruturados sem corpos de requisição. A trilha de auditoria e os originais são dados sensíveis, acessíveis ao proprietário. O dump administrativo contém todas as contas. Proteja os arquivos e a máquina; o projeto não cifra por conta os conteúdos no banco.
- A referência demonstrativa é pública na instância, sem sessão. O Compose publica apenas em loopback. **Não exponha os valores de referência pessoais na internet.** Remova ou substitua a demonstração antes de qualquer publicação.

## Evolução

Os contratos de [mercado](./packages/domain/src/market.ts) separam preço, câmbio, carteira de fundos e eventos dos emissores. Os [coletores independentes](./apps/api/src/catalog-quotes.ts) mantêm a última referência global dos criptoativos e dos [instrumentos da B3 e dos EUA](./apps/api/src/equity-quotes.ts) cobertos; a aplicação a lê pelo vínculo privado, sem escrever na série de preços manuais ou no ledger. A composição permanece manual. O catálogo tem carga global e vínculo privado, e a PTAX possui cache global e referências por lançamento; nenhum provedor recebe dados da carteira. A nova confirmação de troca usa a mesma transação por usuário do ledger. Para AWS, separar configurações de ambiente, usar imagens versionadas, TLS, rede privada para API/RDS, roles sem privilégio de proprietário, KMS/Secrets Manager, backup externo e observabilidade sem dados financeiros. Não há deploy provisionado.

Decisões: [ADR 001 — ledger](./docs/adr/001-ledger.md), [ADR 002 — moedas e exposição](./docs/adr/002-valuation.md), [ADR 003 — acesso e implantação](./docs/adr/003-runtime.md), [ADR 004 — PTAX](./docs/adr/004-ptax.md), [ADR 005 — trocas](./docs/adr/005-trocas.md), [ADR 006 — catálogo](./docs/adr/006-catalogo.md) e [ADR 009 — cotações automáticas](./docs/adr/009-cotacoes-automaticas.md).

## Projeção fiscal

A [ADR 013](./docs/adr/013-apuracao-fiscal.md) descreve as rotas autenticadas, a separação do WAC e o controle de revisões. [Replay fiscal](./packages/domain/src/tax-replay.ts) e [apuração](./packages/domain/src/tax.ts) são funções puras; a [API fiscal](./apps/api/src/tax.ts) lê o ledger efetivo, valida a titularidade e grava somente versões explicitamente confirmadas. A [interface](./apps/web/app/tax-page.tsx) usa os mesmos contratos no computador e no celular. O [gerador de arquivos mensais](./packages/domain/src/decripto.ts) é local, independente do gerador de roteiro anual.
