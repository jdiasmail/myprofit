# ADR 003 — Um backend e dois modos locais de PostgreSQL

**Aceita.** Um backend Fastify concentra autenticação, validação de propriedade e transações. Next oferece uma única origem ao navegador. Docker usa PostgreSQL 17; a alternativa de desenvolvimento usa PGlite em disco. Ambos aplicam as mesmas migrations e compartilham os testes da API. O banco embarcado é de processo único e não replica dados do Compose.

Sessão opaca persistida pelo hash permite revogação imediata. Nenhum segredo é entregue ao navegador. Em vez de microserviços com transações distribuídas, o monólito mantém eventos, partidas, importação e auditoria na mesma transação. Isolamento atual é por filtros obrigatórios e referências compostas; antes de oferecer SaaS, acrescentar defesa em profundidade com RLS e papéis dedicados.
