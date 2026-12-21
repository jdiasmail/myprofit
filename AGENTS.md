# Desenvolvimento

- Trabalhe em português. Use pnpm e Node 22.23+; valide com pnpm lint, pnpm typecheck e pnpm test.
- Domínio puro em packages/domain. Valores financeiros são textos decimais; nunca use Number em cálculo financeiro. Documente mudanças de metodologia e cubra com testes, inclusive replay.
- Não altere silenciosamente o histórico. Use reversões, preserve originais e exija confirmação explícita de ajustes. Isole usuários e valide referências no servidor.
- Não invente preços, fontes ou dados pessoais. Separe demonstrações de dados persistidos. Nenhuma integração deve enviar ordens ou movimentar recursos.
- Migrations versionadas e decisões em docs/adr. Não registre segredos ou históricos em logs.
