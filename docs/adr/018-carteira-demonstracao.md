# 018 — Carteira de demonstração independente

**Aceita.** A rota pública da demonstração sorteia uma composição de três ativos fictícios (ação, ETF e criptomoeda). Cada composição gera compras, vendas parciais e cotações sintéticas em USD. A escolha acontece na API; a geração dos lançamentos e seu replay são determinísticos para a mesma variante.

A interface identifica os valores como fictícios e não os confunde com cotações de mercado. A demonstração usa os cálculos existentes, sem mudar a metodologia, consultar provedores ou gravar dados. Nenhum lançamento é copiado no cadastro de uma conta. As regressões contábeis de BTC/IBIT permanecem nos testes, mas esse exemplo não é mais servido a visitantes.
